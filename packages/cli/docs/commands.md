# Commands

`probara` has twenty-five commands. Each one reads its options from flags and `PROBARA_*` variables
([configuration](configuration.md)), logs on stderr and keeps stdout for machine output
([debugging](debugging.md)).

| Command                                                                     | Use it to                                                         |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [`probara run`](#probara-run)                                               | Run a test command, and exit 0 when only quarantined tests failed |
| [`probara import junit`](#probara-import-junit)                             | Import JUnit XML files into one run                               |
| [`probara import results`](#probara-import-results)                         | Send results files: what a reporter could not send                |
| [`probara import cucumber`](#probara-import-cucumber)                       | Import Cucumber JSON reports as scenario results                  |
| [`probara import bazel`](#probara-import-bazel)                             | Import the tests of a Bazel build                                 |
| [`probara import xcresult`](#probara-import-xcresult)                       | Import the tests of Xcode result bundles                          |
| [`probara validate junit`](#probara-validate-junit)                         | Check JUnit files before importing them                           |
| [`probara validate bazel`](#probara-validate-bazel)                         | Check Bazel build event files before importing them               |
| [`probara run create`](#probara-run-create)                                 | Create a run up front, for shards that share it                   |
| [`probara run close`](#probara-run-close)                                   | Close a shared run once every shard reported into it              |
| [`probara sync gherkin`](#probara-sync-gherkin)                             | Sync the scenarios of `.feature` files to Probara                 |
| [`probara snap upload`](#probara-snap-upload)                               | Send a directory of images as a Snap build                        |
| [`probara snap finalize`](#probara-snap-finalize)                           | Finalize the Snap build the jobs of a run joined by a nonce       |
| [`probara snap wait`](#probara-snap-wait)                                   | Wait for Probara to compare a Snap build                          |
| [`probara snap skip`](#probara-snap-skip)                                   | Send a Snap build without screenshots, which passes               |
| [`probara snap download`](#probara-snap-download)                           | Write the files of a Snap build to a directory                    |
| [`probara vis list`](#probara-vis-list)                                     | List the organization's Vises                                     |
| [`probara vis get`](#probara-vis-get)                                       | Show one Vis                                                      |
| [`probara vis create`](#probara-vis-create)                                 | Upload a recording or a screenshot as a new Vis                   |
| [`probara vis update`](#probara-vis-update)                                 | Rename, describe, move or hide a Vis                              |
| [`probara vis delete`](#probara-vis-delete)                                 | Delete a Vis                                                      |
| [`probara vis record`](#probara-vis-record)                                 | Record a page of a browser an agent drives                        |
| [`probara vis recording-links list`](#probara-vis-recording-links-list)     | List the recording links you manage                               |
| [`probara vis recording-links get`](#probara-vis-recording-links-get)       | Show a recording link and its URL                                 |
| [`probara vis recording-links create`](#probara-vis-recording-links-create) | Create a URL anyone records their screen with                     |
| [`probara vis recording-links update`](#probara-vis-recording-links-update) | Change a recording link                                           |
| [`probara vis recording-links revoke`](#probara-vis-recording-links-revoke) | Stop a recording link for good                                    |
| [`probara vis recording-links delete`](#probara-vis-recording-links-delete) | Delete a recording link, keeping its Vises                        |
| [`probara sourcemaps inject`](#probara-sourcemaps-inject)                   | Give built JavaScript files and their maps a debug ID             |
| [`probara sourcemaps upload`](#probara-sourcemaps-upload)                   | Upload the source maps of a release for error monitoring          |
| [`probara releases new`](#probara-releases-new)                             | Create a release before its events arrive                         |
| [`probara releases finalize`](#probara-releases-finalize)                   | Mark a release as released                                        |
| [`probara releases archive`](#probara-releases-archive)                     | Hide a release from the release list                              |
| [`probara releases restore`](#probara-releases-restore)                     | Bring an archived release back to the release list                |
| [`probara releases set-commits`](#probara-releases-set-commits)             | Tell Probara which commits a release contains                     |
| [`probara releases deploys new`](#probara-releases-deploys-new)             | Record a deploy of a release, resolving issues there              |
| [`probara releases gate`](#probara-releases-gate)                           | Check a release against the gate of its project                   |
| [`probara monitors run`](#probara-monitors-run)                             | Run a cron job with check-ins to its monitor                      |

The help below is the real output of each `--help`: the docs tests check it byte for byte.

## `probara`

<!-- help: probara -->

```text
Usage: probara <command> [options]

Report automated test results to Probara from any CI, manage Probara Vises, upload the source maps and the release commits of error monitoring, and send the check-ins of cron jobs.

Commands:
  run -- <command...>                  Run a test command, and exit 0 when only quarantined tests
                                       failed
  import junit <paths...>              Import JUnit XML files into one Probara run
  import cucumber <paths...>           Import Cucumber JSON reports as the results of their
                                       scenarios
  import bazel <paths...>              Import the tests of a Bazel build from its build events
  import xcresult <paths...>           Import the tests of Xcode result bundles
  import results <paths...>            Send results files: the results a reporter or an import could
                                       not send
  validate junit <paths...>            Check JUnit files before importing them
  validate bazel <paths...>            Check Bazel build event files before importing them
  run create                           Create a run for sharded CI and print its ULID
  run close                            Close a run once every shard reported into it
  sync gherkin <globs...>              Sync the Gherkin scenarios of .feature files with the synced
                                       cases of a project
  snap upload <dir>...                 Send the images of directories as the screenshots of a Snap
                                       build
  snap finalize                        Finalize the Snap build the jobs of a run joined by a nonce
  snap wait                            Wait until Probara has compared a Snap build, and exit with
                                       its outcome
  snap skip                            Send a Snap build without screenshots, which passes at once
  snap download                        Write the screenshots of a compared Snap build to a directory
  vis list                             List the organization's Vises, newest first
  vis get <id>                         Show one Vis
  vis create <file>                    Upload a recording or a screenshot as a new Vis
  vis update <id>                      Change the title, description, folder or visibility of a Vis
  vis delete <id>                      Delete a Vis and all its media
  vis record --cdp <endpoint>          Record a page of a browser over the Chrome DevTools Protocol
                                       as a replay Vis
  sourcemaps inject <dirs...>          Give the built JavaScript files and their source maps a debug
                                       ID
  sourcemaps upload <dirs...>          Upload the source maps with a debug ID for a release
  releases new <version>               Create a release before its events arrive
  releases finalize <version>          Mark a release as released
  releases archive <version>           Hide a release from the release list
  releases restore <version>           Bring an archived release back to the release list
  releases set-commits                 Tell Probara which commits a release contains
  releases deploys <version> new       Record a deploy of a release to an environment
  releases gate <version>              Check a release against the gate of its project
  monitors run <slug> -- <command...>  Run a cron job with check-ins to its monitor
  vis recording-links <command>        Manage recording links: URLs anyone records their screen
                                       with, as a Vis

Options:
  -h, --help  Show the help (of a command, after its name)
  --version   Print the version

Run "probara <command> --help" for the options of a command.
```

- `probara --version` prints the version on stdout.
- `probara` without a command prints this help on stderr and exits 2.
- `probara import --help` and `probara validate --help` list the commands of each group. `probara run`
  is a command itself ([below](#probara-run)), next to `probara run create` and `probara run close`:

<!-- help: import -->

```text
Usage: probara import <format> [options]

Commands:
  junit <paths...>     Import JUnit XML files into one Probara run
  cucumber <paths...>  Import Cucumber JSON reports as the results of their scenarios
  bazel <paths...>     Import the tests of a Bazel build from its build events
  xcresult <paths...>  Import the tests of Xcode result bundles
  results <paths...>   Send results files: the results a reporter or an import could not send

Run "probara import <format> --help" for its options.
```

<!-- help: validate -->

```text
Usage: probara validate <command> [options]

Commands:
  junit <paths...>  Check JUnit files before importing them
  bazel <paths...>  Check Bazel build event files before importing them

Run "probara validate <command> --help" for its options.
```

`probara sync --help` lists the sync commands (there is one so far):

<!-- help: sync -->

```text
Usage: probara sync <command> [options]

Commands:
  gherkin <globs...>  Sync the Gherkin scenarios of .feature files with the synced cases of a
                      project

Run "probara sync <command> --help" for its options.
```

`probara snap --help` lists the commands of Probara Snap:

<!-- help: snap -->

```text
Usage: probara snap <command> [options]

Commands:
  upload <dir>...  Send the images of directories as the screenshots of a Snap build
  finalize         Finalize the Snap build the jobs of a run joined by a nonce
  wait             Wait until Probara has compared a Snap build, and exit with its outcome
  skip             Send a Snap build without screenshots, which passes at once
  download         Write the screenshots of a compared Snap build to a directory

Run "probara snap <command> --help" for its options.
```

`probara vis --help` lists the commands of Probara Vis:

<!-- help: vis -->

```text
Usage: probara vis <command> [options]

Commands:
  list                       List the organization's Vises, newest first
  get <id>                   Show one Vis
  create <file>              Upload a recording or a screenshot as a new Vis
  update <id>                Change the title, description, folder or visibility of a Vis
  delete <id>                Delete a Vis and all its media
  record --cdp <endpoint>    Record a page of a browser over the Chrome DevTools Protocol as a
                             replay Vis
  recording-links <command>  Manage recording links: URLs anyone records their screen with, as a Vis

Run "probara vis <command> --help" for its options.
```

`probara sourcemaps --help` lists the commands of the source maps of error monitoring:

<!-- help: sourcemaps -->

```text
Usage: probara sourcemaps <command> [options]

Commands:
  inject <dirs...>  Give the built JavaScript files and their source maps a debug ID
  upload <dirs...>  Upload the source maps with a debug ID for a release

Run "probara sourcemaps <command> --help" for its options.
```

`probara releases --help` lists the commands of the releases of error monitoring:

<!-- help: releases -->

```text
Usage: probara releases <command> [options]

Commands:
  new <version>          Create a release before its events arrive
  finalize <version>     Mark a release as released
  archive <version>      Hide a release from the release list
  restore <version>      Bring an archived release back to the release list
  set-commits            Tell Probara which commits a release contains
  deploys <version> new  Record a deploy of a release to an environment
  gate <version>         Check a release against the gate of its project

Run "probara releases <command> --help" for its options.
```

## `probara run`

<!-- help: run -->

```text
Usage: probara run [options] -- <command...>

Run a test command, and exit 0 when only quarantined tests failed.

Runs the command with its input and output untouched, sends the reports it writes to one Probara
run, and exits with its exit code. When the command failed only because of tests quarantined in
Probara, the exit code is 0. Wrap the test command alone, not a script that also builds or lints:
what the reports do not say cannot be told apart.

Name each report with --junit, --cucumber, --bazel or --xcresult: files, directories or globs,
quoted so the shell leaves them to probara. A report that was there before the command, a missing,
empty or cut one, a failure outside a test, an exit code the tool does not use for failed tests, a
signal, or Probara out of reach keep the exit code of the command.

Cypress needs no report: the Probara reporter of the command (@probara/cypress-reporter) sends the
results and decides. The reporters of Playwright, Jest, Vitest and Cucumber change the exit code
themselves and need no probara run.

probara run create and probara run close manage a run that several jobs share.

Example:
  probara run --junit "reports/*.xml" -- pytest --junitxml=reports/pytest.xml
  probara run --bazel bep.json -- bazel test //... --build_event_json_file=bep.json
  probara run -- cypress run

Options:
  --project <code>                 Project code, such as SHOP
                                   env: PROBARA_PROJECT
  --projects <code>                Another project whose cases results may go to, each in its own
                                   run (repeatable, or comma-separated)
                                   env: PROBARA_PROJECTS
  --base-url <url>                 Probara URL
                                   env: PROBARA_BASE_URL
                                   default: https://app.probara.net
  --run-ulid <ulid>                An existing run: import into it instead of creating one, or close
                                   it
                                   env: PROBARA_RUN_ULID
  --run-ulids <code=ulid>          An existing run of a project to import into, such as WEB=<ulid>
                                   (repeatable, or comma-separated)
                                   env: PROBARA_RUN_ULIDS
  --run-name <name>                Name of a new run
                                   env: PROBARA_RUN_NAME
                                   default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>         Description of a new run
                                   env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>          Environment of a new run
                                   env: PROBARA_ENVIRONMENT_ID
  --environment <name>             Environment of a new run by name
                                   env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>            Milestone of a new run
                                   env: PROBARA_MILESTONE_ID
  --milestone <ref>                Milestone of a new run by display id (M-3) or name
                                   env: PROBARA_MILESTONE
  --plan <ref>                     Test plan of a new run by display id (PLAN-2) or name
                                   env: PROBARA_PLAN
  --configuration <ulid>           Configuration of a new run (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>     Configuration of a new run by name, such as Browser=Chrome
                                   (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATIONS
  --tag <tag>                      Tag of a new run (repeatable, or comma-separated)
                                   env: PROBARA_RUN_TAGS
  --branch <name>                  Branch of the run source
                                   env: PROBARA_BRANCH
                                   default: detected from the CI
  --commit <sha>                   Commit of the run source
                                   env: PROBARA_COMMIT
                                   default: detected from the CI
  --build-url <url>                CI build URL of the run source
                                   env: PROBARA_BUILD_URL
                                   default: detected from the CI
  --repository <owner/name>        Repository of the run source
                                   env: PROBARA_REPOSITORY
                                   default: detected from the CI, then from git
  --commit-author <name>           Author of the commit
                                   env: PROBARA_COMMIT_AUTHOR
                                   default: detected from the CI, then from git
  --pull-request-number <number>   Pull request the results are for
                                   env: PROBARA_PULL_REQUEST_NUMBER
                                   default: detected from the CI
  --pull-request-url <url>         Page of the pull request
                                   env: PROBARA_PULL_REQUEST_URL
                                   default: detected from the CI
  --workflow <name>                CI workflow (pipeline) of the results
                                   env: PROBARA_WORKFLOW
                                   default: detected from the CI
  --job <name>                     CI job of the results
                                   env: PROBARA_CI_JOB
                                   default: detected from the CI
  --job-url <url>                  Page of the CI job
                                   env: PROBARA_CI_JOB_URL
                                   default: detected from the CI
  --ci-run-id <id>                 CI run of the results, the same in every job of it
                                   env: PROBARA_CI_RUN_ID
                                   default: detected from the CI
  --machine <id>                   What tells this execution of the job from the others of the same
                                   CI run, such as the legs of a matrix
                                   env: PROBARA_MACHINE
                                   default: detected from the CI
  --variant <name>                 What tells these executions from others of the same tests, such
                                   as linux or node-24: they are never compared with each other
                                   env: PROBARA_VARIANT
  --codeowners <path>              CODEOWNERS file the owners of each test file come from
                                   env: PROBARA_CODEOWNERS
                                   default: the CODEOWNERS file GitHub or GitLab reads
  --no-source                      Send no run source (branch, commit, build URL)
  --[no-]create-missing-cases      Create a case for a test that matches none
                                   env: PROBARA_CREATE_MISSING_CASES
                                   default: true
  --suite-ulid <ulid>              Suite that created cases go under
                                   env: PROBARA_SUITE_ULID
                                   default: the project root
  --[no-]close-run                 Close the run after the import
                                   env: PROBARA_CLOSE_RUN
                                   default: true for a new run, false for an existing one
                                   (--run-ulid)
  --[no-]attachments               Upload the files the reports reference
                                   env: PROBARA_UPLOAD_ATTACHMENTS
                                   default: true
  --attach-output                  Also attach each testcase's system-out and system-err as text
                                   files
  --dialect <name>                 JUnit dialect of every file, instead of detecting it per file
                                   values: auto, jest, pytest, playwright, surefire, gotestsum,
                                   cypress-junit, vitest, generic
                                   default: auto
  --error-status <status>          Status of a testcase with an <error>
                                   values: failed, blocked
                                   default: failed
  --status-mapping <from=to>       Send the results of a status, or of a word of the report such as
                                   error, with the slug of another, such as failed=known_issue
                                   (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_MAPPING
  --status-filter <status>         Send no result with this status (its slug), after
                                   --status-mapping (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_FILTER
  --assign-failed-to <email>       Assign failed results without an assignee to this member, in turn
                                   (repeatable, or comma-separated)
                                   env: PROBARA_ASSIGN_FAILED_TO
  --root-dir <dir>                 Directory the file paths of automation keys are relative to
                                   default: the current directory
  --quarantine <mode>              Whether the failure of a test quarantined in Probara leaves the
                                   exit code alone; dry-run only says what it would do
                                   values: on, off, dry-run
                                   env: PROBARA_QUARANTINE
                                   default: on, when the project uses it
  --junit <path>                   JUnit file, directory or glob the command writes (repeatable)
  --repeat-command <command>       Command that runs one test, to repeat the new tests of --junit:
                                   {id}, {name}, {class} and {file} are the test, {report} the JUnit
                                   file to write
  --repeat-exclude <pattern>       Name of new tests --repeat-command never repeats; * stands for
                                   any text (repeatable)
  --cucumber <path>                Cucumber JSON file, directory or glob the command writes
                                   (repeatable)
  --bazel <path>                   Build event file the command writes (--build_event_json_file or
                                   --build_event_binary_file) (repeatable)
  --xcresult <path>                Xcode result bundle the command writes (macOS), or its tests as
                                   JSON (repeatable)
  --failed-tests-exit-code <code>  Exit code the test command ends with when tests fail, such as 2
                                   for make: any other one is never excused
                                   default: what the tool of the reports exits with
  --dry-run                        Run the command, print what would be sent and exit as quarantine
                                   says; send nothing, not even from the Probara reporters of the
                                   command
  --results-file <path>            JSON file the results that were not sent are written to
                                   env: PROBARA_RESULTS_FILE
  --summary-file <path>            JSON file the summary of the command is written to
  --timeout <ms>                   Timeout of one HTTP attempt, in milliseconds
                                   default: 30000
  --max-retries <n>                Retries of a failed request, 0 to 10
                                   default: 4
  --chunk-size <n>                 Results per report request, 1 to 500
                                   default: 500
  --attachment-concurrency <n>     Results whose attachments upload at the same time, 1 to 8
                                   default: 2
  --debug                          Log every request
                                   env: PROBARA_DEBUG
                                   default: false
  -h, --help                       Show this help

Environment:
  PROBARA_API_TOKEN     The API token (required). There is no flag for it: a command line leaks.
  PROBARA_GITHUB_TOKEN  Else GITHUB_TOKEN. Without PROBARA_API_TOKEN, reports a pull request from a
                        fork in GitHub Actions, when the project takes them.
  PROBARA_ENABLED       false turns reporting off: nothing is sent, and the exit code is the
                        command's.

Exit codes:
  0                             The command exited 0, or failed only because of tests quarantined in
                                Probara, which recorded them.
  the exit code of the command  Anything else: a test that is not quarantined failed, something
                                failed outside the tests, a report is missing, old, empty or cut, or
                                Probara could not be reached or is not configured (the log says
                                why). A command ended by a signal exits 128 plus its number.
  2                             Usage error (no command after --, an unknown option, an invalid
                                value): the command was not run. A command that exits 2 exits 2 too.
  127                           The command could not be started (not found or not executable).
```

### Examples

Wrap the command that runs the tests, and name the report it writes. The step fails with the exit
code of the command, unless every failure is a test quarantined in Probara
([quarantine](quarantine.md)):

```bash
probara run --junit test-reports/junit.xml -- pytest --junitxml=test-reports/junit.xml
probara run --junit "test-reports/*.xml" -- npx jest --ci
```

A Bazel build, read from its build events:

```bash
probara run --bazel bep.json -- bazel test //... --build_event_json_file=bep.json
```

Cypress, whose [Probara reporter](https://github.com/cynch-me/probara-sdk/blob/main/packages/cypress-reporter/README.md)
sends the results itself, so no report is named:

```bash
probara run -- npx cypress run
```

A script that exits 2 when tests fail:

```bash
probara run --junit test-reports/junit.xml --failed-tests-exit-code 2 -- ./scripts/test.sh
```

## `probara import junit`

<!-- help: import junit -->

```text
Usage: probara import junit [options] <paths...>

Import JUnit XML files into one Probara run.

Each path is a file, a directory (every *.xml beneath it) or a glob, relative to the current
directory. Quote globs so the shell leaves them to probara. Every file is parsed before anything is
sent: one invalid file sends nothing.

Tests link to cases by a probara_case property or by a <PROJECT>-<n> id in their name; the others
match by automation key, and missing cases are created.

With --fail-on-failed-tests, a test quarantined in Probara does not fail the command: the exit code
is 0 when every failure is quarantined, nothing else failed and Probara recorded them.
--test-exit-code does the same with the exit code of the test command, so a crash its report does
not show still fails the job.

Options:
  --project <code>                 Project code, such as SHOP; case ids in test names use it
                                   env: PROBARA_PROJECT
  --projects <code>                Another project whose cases results may go to, each in its own
                                   run (repeatable, or comma-separated)
                                   env: PROBARA_PROJECTS
  --base-url <url>                 Probara URL
                                   env: PROBARA_BASE_URL
                                   default: https://app.probara.net
  --run-ulid <ulid>                An existing run: import into it instead of creating one, or close
                                   it
                                   env: PROBARA_RUN_ULID
  --run-ulids <code=ulid>          An existing run of a project to import into, such as WEB=<ulid>
                                   (repeatable, or comma-separated)
                                   env: PROBARA_RUN_ULIDS
  --run-name <name>                Name of a new run
                                   env: PROBARA_RUN_NAME
                                   default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>         Description of a new run
                                   env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>          Environment of a new run
                                   env: PROBARA_ENVIRONMENT_ID
  --environment <name>             Environment of a new run by name
                                   env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>            Milestone of a new run
                                   env: PROBARA_MILESTONE_ID
  --milestone <ref>                Milestone of a new run by display id (M-3) or name
                                   env: PROBARA_MILESTONE
  --plan <ref>                     Test plan of a new run by display id (PLAN-2) or name
                                   env: PROBARA_PLAN
  --configuration <ulid>           Configuration of a new run (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>     Configuration of a new run by name, such as Browser=Chrome
                                   (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATIONS
  --tag <tag>                      Tag of a new run (repeatable, or comma-separated)
                                   env: PROBARA_RUN_TAGS
  --branch <name>                  Branch of the run source
                                   env: PROBARA_BRANCH
                                   default: detected from the CI
  --commit <sha>                   Commit of the run source
                                   env: PROBARA_COMMIT
                                   default: detected from the CI
  --build-url <url>                CI build URL of the run source
                                   env: PROBARA_BUILD_URL
                                   default: detected from the CI
  --repository <owner/name>        Repository of the run source
                                   env: PROBARA_REPOSITORY
                                   default: detected from the CI, then from git
  --commit-author <name>           Author of the commit
                                   env: PROBARA_COMMIT_AUTHOR
                                   default: detected from the CI, then from git
  --pull-request-number <number>   Pull request the results are for
                                   env: PROBARA_PULL_REQUEST_NUMBER
                                   default: detected from the CI
  --pull-request-url <url>         Page of the pull request
                                   env: PROBARA_PULL_REQUEST_URL
                                   default: detected from the CI
  --workflow <name>                CI workflow (pipeline) of the results
                                   env: PROBARA_WORKFLOW
                                   default: detected from the CI
  --job <name>                     CI job of the results
                                   env: PROBARA_CI_JOB
                                   default: detected from the CI
  --job-url <url>                  Page of the CI job
                                   env: PROBARA_CI_JOB_URL
                                   default: detected from the CI
  --ci-run-id <id>                 CI run of the results, the same in every job of it
                                   env: PROBARA_CI_RUN_ID
                                   default: detected from the CI
  --machine <id>                   What tells this execution of the job from the others of the same
                                   CI run, such as the legs of a matrix
                                   env: PROBARA_MACHINE
                                   default: detected from the CI
  --variant <name>                 What tells these executions from others of the same tests, such
                                   as linux or node-24: they are never compared with each other
                                   env: PROBARA_VARIANT
  --codeowners <path>              CODEOWNERS file the owners of each test file come from
                                   env: PROBARA_CODEOWNERS
                                   default: the CODEOWNERS file GitHub or GitLab reads
  --no-source                      Send no run source (branch, commit, build URL)
  --[no-]create-missing-cases      Create a case for a test that matches none
                                   env: PROBARA_CREATE_MISSING_CASES
                                   default: true
  --suite-ulid <ulid>              Suite that created cases go under
                                   env: PROBARA_SUITE_ULID
                                   default: the project root
  --[no-]close-run                 Close the run after the import
                                   env: PROBARA_CLOSE_RUN
                                   default: true for a new run, false for an existing one
                                   (--run-ulid)
  --[no-]attachments               Upload the files the reports reference
                                   env: PROBARA_UPLOAD_ATTACHMENTS
                                   default: true
  --attach-output                  Also attach each testcase's system-out and system-err as text
                                   files
  --dialect <name>                 JUnit dialect of every file, instead of detecting it per file
                                   values: auto, jest, pytest, playwright, surefire, gotestsum,
                                   cypress-junit, vitest, generic
                                   default: auto
  --error-status <status>          Status of a testcase with an <error>
                                   values: failed, blocked
                                   default: failed
  --status-mapping <from=to>       Send the results of a status, or of a word of the report such as
                                   error, with the slug of another, such as failed=known_issue
                                   (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_MAPPING
  --status-filter <status>         Send no result with this status (its slug), after
                                   --status-mapping (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_FILTER
  --assign-failed-to <email>       Assign failed results without an assignee to this member, in turn
                                   (repeatable, or comma-separated)
                                   env: PROBARA_ASSIGN_FAILED_TO
  --root-dir <dir>                 Directory the file paths of automation keys are relative to
                                   default: the current directory
  --fail-on-failed-tests           Exit 3 for a failed or blocked test, or an unhandled error left
                                   out
  --quarantine <mode>              Whether the failure of a test quarantined in Probara leaves the
                                   exit code alone; dry-run only says what it would do
                                   values: on, off, dry-run
                                   env: PROBARA_QUARANTINE
                                   default: on, when the project uses it
  --allow-empty                    Exit 0 when no file matches, instead of 2
  --failed-tests-exit-code <code>  Exit code the test command ends with when tests fail, such as 2
                                   for make: any other one is never excused
                                   default: what the tool of the reports exits with
  --test-exit-code <code>          What the test command exited with: exit with it, unless only
                                   tests quarantined in Probara explain it
                                   env: PROBARA_TEST_EXIT_CODE
  --dry-run                        Print what would be sent, and send nothing (no token needed);
                                   with --fail-on-failed-tests, exit as quarantine says, which needs
                                   the token to read it
  --results-file <path>            JSON file the results that were not sent are written to
                                   env: PROBARA_RESULTS_FILE
  --summary-file <path>            JSON file the summary of the command is written to, the same as
                                   --json
  --timeout <ms>                   Timeout of one HTTP attempt, in milliseconds
                                   default: 30000
  --max-retries <n>                Retries of a failed request, 0 to 10
                                   default: 4
  --chunk-size <n>                 Results per report request, 1 to 500
                                   default: 500
  --attachment-concurrency <n>     Results whose attachments upload at the same time, 1 to 8
                                   default: 2
  --json                           Print a JSON summary on stdout
  --debug                          Log every request
                                   env: PROBARA_DEBUG
                                   default: false
  -h, --help                       Show this help

Environment:
  PROBARA_API_TOKEN     The API token (required). There is no flag for it: a command line leaks.
  PROBARA_GITHUB_TOKEN  Else GITHUB_TOKEN. Without PROBARA_API_TOKEN, reports a pull request from a
                        fork in GitHub Actions, when the project takes them.
  PROBARA_ENABLED       false turns reporting off: nothing is sent. The files are still read, so a
                        missing or invalid file exits 2, and --fail-on-failed-tests still exits 3
                        when a test failed or an unhandled error was left out.

Exit codes:
  0                             Done (reported, created or closed); or disabled by
                                PROBARA_ENABLED=false; or a dry run. With --fail-on-failed-tests,
                                dry run included: no test failed, or only tests quarantined in
                                Probara did.
  1                             Reporting to Probara failed (a failed or partial report, invalid
                                results, failed uploads, a failed close). Read the log before
                                re-running: a re-run creates a new run unless --run-ulid is given,
                                and results sent again into the same run are recorded again (each
                                run case keeps the last outcome).
  2                             Usage, configuration or input error (unknown option, invalid value,
                                not configured, no file matched, invalid XML). Nothing was sent.
  3                             A test that is not quarantined failed or was blocked, or something
                                failed outside the tests (an unhandled error, a hook, a file that
                                could not run), or Probara could not say which tests are
                                quarantined; and --fail-on-failed-tests was given. Codes 1 and 2
                                win.
  the code of --test-exit-code  The test command failed, and quarantined tests alone do not explain
                                it: another test failed, no test of the reports did, the code is not
                                the one its tool has for failed tests, or a report is missing. Code
                                2 wins.
```

### What it does

1. Expands every path: a file, a directory (every `*.xml` beneath it) or a glob. Patterns keep
   their order, the files of each pattern are sorted, and a file matched twice is read once. A
   pattern that matches nothing is a warning; when none matches, the command exits 2 with one
   error naming them all. Glob patterns use `/`, even on Windows
   ([no JUnit file matched](troubleshooting.md#no-junit-file-matched)).
2. Parses every file and detects its [dialect](junit.md#dialect-detection). One file that is not
   well-formed XML, or not a JUnit report, stops the command before anything is sent (exit 2).
3. Logs a pre-flight block: each file with its dialect and number of results (the first 10 files;
   `--debug` lists the others), the totals, the project, the run, the base URL, and whether missing
   cases are created and attachments uploaded. The token is never printed.
4. Sends the results in [chunks](network.md#chunks-and-ordering) into one run, uploads the
   [attachments](attachments.md), and closes the run.
5. When reporting failed (exit 1) and the run is still open, the last log line names the run and,
   for a new run, the `--run-ulid` that imports into it
   ([the run was left open](troubleshooting.md#the-run-was-left-open)).

### Examples

Import one report, a folder of Surefire reports, or every XML file under `reports/`:

```bash
probara import junit junit.xml
probara import junit target/surefire-reports
probara import junit "reports/**/*.xml"
```

Several paths and patterns go into the same run:

```bash
probara import junit reports/pytest.xml reports/go.xml
```

Name and tag the new run, and put the cases it creates under a suite:

```bash
probara import junit junit.xml --run-name "Nightly regression" --tag nightly --tag api
probara import junit junit.xml --tag nightly,api --suite-ulid 01J9Z3K4M5N6P7Q8R9S0T1V2W4
```

Only link to existing cases, and never create one ([linking](linking.md#turning-case-creation-off)):

```bash
probara import junit junit.xml --no-create-missing-cases
```

Import into a run that already exists. The run stays open, the default for an existing run:

```bash
probara import junit junit.xml --run-ulid 01J9Z3K4M5N6P7Q8R9S0T1V2W3
```

Fail the step when a test failed or an unhandled error was left out, after the results were
sent ([exit codes](exit-codes.md)):

```bash
probara import junit junit.xml --fail-on-failed-tests # exit 3
```

See what would be sent, as JSON, without a token ([debugging](debugging.md#dry-run)):

```bash
probara import junit junit.xml --dry-run --json
```

## `probara import results`

<!-- help: import results -->

```text
Usage: probara import results [options] <paths...>

Send results files: the results a reporter or an import could not send.

A reporter or import with --results-file (PROBARA_RESULTS_FILE) writes the results it could not send
to that JSON file, or every result while reporting is off; when a file is already there, it writes
the first free sibling (probara-results-2.json, ...). This sends them, into the runs each file names
(or the run it describes), with its project and settings; flags, then PROBARA_* variables, win over
each file.

Each path is a file or a glob, relative to the current directory: quote globs so the shell leaves
them to probara, as in probara import results 'probara-results*.json'. Every file is read and
checked before anything is sent: one that cannot be imported sends nothing. When no file matches,
nothing was left unsent: the exit code is 0.

Each file is consumed on its own: once every result in it was sent, it is deleted with its
<name>-attachments folder; otherwise it is rewritten with only the results still unsent, so running
this again never sends a result twice. An attachment whose upload failed is gone with it: the file
no longer holds its result. --dry-run and PROBARA_ENABLED=false leave every file as it is.

Options:
  --project <code>              Project code, such as SHOP
                                env: PROBARA_PROJECT
  --projects <code>             Another project whose cases results may go to, each in its own run
                                (repeatable, or comma-separated)
                                env: PROBARA_PROJECTS
  --base-url <url>              Probara URL
                                env: PROBARA_BASE_URL
                                default: https://app.probara.net
  --run-ulid <ulid>             An existing run: import into it instead of creating one, or close it
                                env: PROBARA_RUN_ULID
  --run-ulids <code=ulid>       An existing run of a project to import into, such as WEB=<ulid>
                                (repeatable, or comma-separated)
                                env: PROBARA_RUN_ULIDS
  --run-name <name>             Name of a new run
                                env: PROBARA_RUN_NAME
                                default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>      Description of a new run
                                env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>       Environment of a new run
                                env: PROBARA_ENVIRONMENT_ID
  --environment <name>          Environment of a new run by name
                                env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>         Milestone of a new run
                                env: PROBARA_MILESTONE_ID
  --milestone <ref>             Milestone of a new run by display id (M-3) or name
                                env: PROBARA_MILESTONE
  --plan <ref>                  Test plan of a new run by display id (PLAN-2) or name
                                env: PROBARA_PLAN
  --configuration <ulid>        Configuration of a new run (repeatable, or comma-separated)
                                env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>  Configuration of a new run by name, such as Browser=Chrome
                                (repeatable, or comma-separated)
                                env: PROBARA_CONFIGURATIONS
  --tag <tag>                   Tag of a new run (repeatable, or comma-separated)
                                env: PROBARA_RUN_TAGS
  --branch <name>               Branch of the run source
                                env: PROBARA_BRANCH
                                default: detected from the CI
  --commit <sha>                Commit of the run source
                                env: PROBARA_COMMIT
                                default: detected from the CI
  --build-url <url>             CI build URL of the run source
                                env: PROBARA_BUILD_URL
                                default: detected from the CI
  --no-source                   Send no run source (branch, commit, build URL)
  --[no-]create-missing-cases   Create a case for a test that matches none
                                env: PROBARA_CREATE_MISSING_CASES
                                default: true
  --suite-ulid <ulid>           Suite that created cases go under
                                env: PROBARA_SUITE_ULID
                                default: the project root
  --[no-]close-run              Close the run after the import
                                env: PROBARA_CLOSE_RUN
                                default: true for a new run, false for an existing one (--run-ulid)
  --[no-]attachments            Upload the files the reports reference
                                env: PROBARA_UPLOAD_ATTACHMENTS
                                default: true
  --status-mapping <from=to>    Send the results of a status, or of a word of the report such as
                                error, with the slug of another, such as failed=known_issue
                                (repeatable, or comma-separated)
                                env: PROBARA_STATUS_MAPPING
  --status-filter <status>      Send no result with this status (its slug), after --status-mapping
                                (repeatable, or comma-separated)
                                env: PROBARA_STATUS_FILTER
  --assign-failed-to <email>    Assign failed results without an assignee to this member, in turn
                                (repeatable, or comma-separated)
                                env: PROBARA_ASSIGN_FAILED_TO
  --root-dir <dir>              Directory the file paths of automation keys are relative to; the
                                results file's own comes first
                                default: the current directory
  --dry-run                     Print what would be sent, and send nothing (no token needed)
  --timeout <ms>                Timeout of one HTTP attempt, in milliseconds
                                default: 30000
  --max-retries <n>             Retries of a failed request, 0 to 10
                                default: 4
  --chunk-size <n>              Results per report request, 1 to 500
                                default: 500
  --attachment-concurrency <n>  Results whose attachments upload at the same time, 1 to 8
                                default: 2
  --json                        Print a JSON summary on stdout
  --debug                       Log every request
                                env: PROBARA_DEBUG
                                default: false
  -h, --help                    Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done (reported); or no results file matched (nothing was left unsent); or disabled by
     PROBARA_ENABLED=false; or a dry run.
  1  Reporting to Probara failed (a failed or partial report, invalid results, failed uploads, a
     failed close). Read the log before re-running: results sent again into the same run are
     recorded again (each run case keeps the last outcome); a results file keeps what was not sent
     (--results-file, or the file import results sends).
  2  Usage, configuration or input error (unknown option, invalid value, not configured, a
     directory, a file that cannot be read or is not a results file). Nothing was sent: every file
     is checked first.
```

### What it does

A reporter (such as [`@probara/playwright-reporter`](https://github.com/cynch-me/probara-sdk/blob/main/packages/playwright-reporter/README.md))
or `import junit` with `--results-file` (`PROBARA_RESULTS_FILE`) writes the results it could not
send to that JSON file: those of a failed report and every report after it, when Probara was
down, the network was lost or a project refused. With reporting off (`PROBARA_ENABLED=false`), it
writes every result; a reporter does too without a token, while `import junit` without a token is
an error (exit 2) and writes nothing. The file is only written when there is something in it, and
a file already at that path is never touched: the writer takes the first free sibling
(`probara-results-2.json`, `probara-results-3.json`, ...) and logs its path.

1. Expands each path: a file, or a glob (quote it). A directory is refused (exit 2): not every
   JSON file in it is a results file. Files come in the order they were written:
   `probara-results.json`, then `probara-results-2.json`, and so on.
2. When no file matches, logs `No results file matched ...: nothing was left unsent` and exits 0:
   the reporters sent everything. The flags and variables are still checked (exit 2 when wrong).
3. Reads every file (version 1): its project, `--projects`, runs and settings, and its results.
   A file that cannot be read, is not JSON or is not a results file, or whose settings are wrong,
   stops the command before anything is sent (exit 2). An empty file a glob matches is skipped
   with a warning and left where it is: it holds no result (reporters never leave one, but an
   earlier version could when it stopped halfway). Named on its own, it stops the command too.
   A results file is trusted input: its attachments are uploaded from the paths it names, so
   import only the files your own jobs wrote. An attachment whose relative path leads outside the
   folder of the file (`../secret.txt`) is left out with a warning; absolute paths are kept.
4. Sends each file on its own, taking the flags first, then the `PROBARA_*` variables, then the
   file: `--run-ulid` or `PROBARA_RUN_ULID` sends into another run than the one the file names.
   It logs the same pre-flight block as `import junit` for each file, and sends its results into
   the runs the file names (the results go back into the run their report left open) or into the
   run it describes. Each run is closed like the first import would have: a run it created is
   closed, a run it reused stays open, unless `--close-run`, `--no-close-run` or
   `PROBARA_CLOSE_RUN` says otherwise for every run.
5. Consumes each file: once every result in it was sent, it deletes the file and its
   `<name>-attachments/` folder; otherwise it rewrites the file with only the results still
   unsent, naming the runs they go back into (written to a temporary file, then renamed over it).
   A file that fails does not stop the next ones; the command exits 1 when any file failed.
   Running it again never sends a result twice, so a CI step can import whatever is there.
   `--dry-run` and `PROBARA_ENABLED=false` leave every file as it is, and `PROBARA_RESULTS_FILE`
   does not apply: it names the file reporters write.

The files a reporter stored next to the file, in its `<name>-attachments/` folder, are referenced
relative to the file: move or download the file and its folder together, anywhere, and import it
from there. Any other file (Playwright's output folder) is referenced by its absolute path: keep it
there until the file is sent. An upload that fails once
its result was recorded is not kept for later: the result is no longer in the file, and the folder
goes with the file once every result was sent. The log and `summary.attachmentErrors` name it.

With `--json`, stdout holds `{ exitCode, files: [{ path, results, status, tests, summary }] }`, one
entry per file sent (`files` is empty when no file matched), and with `--dry-run`
`{ dryRun: true, exitCode, files: [{ path, results, tests, invalid, entries, filtered, dropped }] }`.

### Examples

Keep what could not be sent:

```bash
probara import junit junit.xml --results-file probara-results.json
```

Send it later, with every sibling a later run wrote: nothing matching exits 0, and each file is
deleted once everything in it was sent.

```bash
probara import results 'probara-results*.json'
```

See what would be sent, without a token:

```bash
probara import results probara-results.json --dry-run
```

<!-- output: import -->

```text
$ probara import results probara-results.json
[probara] probara-results.json: 10 results
[probara] Results: 10 (7 passed, 2 failed, 1 skipped, 0 blocked)
[probara] Project: SHOP
[probara] Run: new run "Automated run 2026-09-29 14:05 UTC"
[probara] Base URL: https://app.probara.net
[probara] Missing cases: created
[probara] Attachments: on
[probara] Recorded 10 results (10 new cases, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
[probara] Deleted probara-results.json: every result was sent
```

## `probara import cucumber`

<!-- help: import cucumber -->

```text
Usage: probara import cucumber [options] <paths...>

Import Cucumber JSON reports as the results of their scenarios.

Reads the Cucumber JSON that cucumber-js (--format json), Cucumber-JVM and playwright-bdd write.
Each path is a file, a directory (every *.json beneath it) or a glob, relative to the current
directory. Every file is read and checked before anything is sent: one invalid file sends nothing.

A scenario is keyed the way probara sync gherkin keys it: its feature file, read under --root-dir,
gives its Feature and Scenario names, and each row of a Scenario Outline is a result with the
Examples values as its parameters. A feature file that is not there keys the scenarios by the names
in the report.

With --fail-on-failed-tests, a test quarantined in Probara does not fail the command: the exit code
is 0 when every failure is quarantined, nothing else failed and Probara recorded them.
--test-exit-code does the same with the exit code of the test command, so a crash its report does
not show still fails the job.

Options:
  --project <code>                 Project code, such as SHOP
                                   env: PROBARA_PROJECT
  --projects <code>                Another project whose cases results may go to, each in its own
                                   run (repeatable, or comma-separated)
                                   env: PROBARA_PROJECTS
  --base-url <url>                 Probara URL
                                   env: PROBARA_BASE_URL
                                   default: https://app.probara.net
  --run-ulid <ulid>                An existing run: import into it instead of creating one, or close
                                   it
                                   env: PROBARA_RUN_ULID
  --run-ulids <code=ulid>          An existing run of a project to import into, such as WEB=<ulid>
                                   (repeatable, or comma-separated)
                                   env: PROBARA_RUN_ULIDS
  --run-name <name>                Name of a new run
                                   env: PROBARA_RUN_NAME
                                   default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>         Description of a new run
                                   env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>          Environment of a new run
                                   env: PROBARA_ENVIRONMENT_ID
  --environment <name>             Environment of a new run by name
                                   env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>            Milestone of a new run
                                   env: PROBARA_MILESTONE_ID
  --milestone <ref>                Milestone of a new run by display id (M-3) or name
                                   env: PROBARA_MILESTONE
  --plan <ref>                     Test plan of a new run by display id (PLAN-2) or name
                                   env: PROBARA_PLAN
  --configuration <ulid>           Configuration of a new run (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>     Configuration of a new run by name, such as Browser=Chrome
                                   (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATIONS
  --tag <tag>                      Tag of a new run (repeatable, or comma-separated)
                                   env: PROBARA_RUN_TAGS
  --branch <name>                  Branch of the run source
                                   env: PROBARA_BRANCH
                                   default: detected from the CI
  --commit <sha>                   Commit of the run source
                                   env: PROBARA_COMMIT
                                   default: detected from the CI
  --build-url <url>                CI build URL of the run source
                                   env: PROBARA_BUILD_URL
                                   default: detected from the CI
  --repository <owner/name>        Repository of the run source
                                   env: PROBARA_REPOSITORY
                                   default: detected from the CI, then from git
  --commit-author <name>           Author of the commit
                                   env: PROBARA_COMMIT_AUTHOR
                                   default: detected from the CI, then from git
  --pull-request-number <number>   Pull request the results are for
                                   env: PROBARA_PULL_REQUEST_NUMBER
                                   default: detected from the CI
  --pull-request-url <url>         Page of the pull request
                                   env: PROBARA_PULL_REQUEST_URL
                                   default: detected from the CI
  --workflow <name>                CI workflow (pipeline) of the results
                                   env: PROBARA_WORKFLOW
                                   default: detected from the CI
  --job <name>                     CI job of the results
                                   env: PROBARA_CI_JOB
                                   default: detected from the CI
  --job-url <url>                  Page of the CI job
                                   env: PROBARA_CI_JOB_URL
                                   default: detected from the CI
  --ci-run-id <id>                 CI run of the results, the same in every job of it
                                   env: PROBARA_CI_RUN_ID
                                   default: detected from the CI
  --machine <id>                   What tells this execution of the job from the others of the same
                                   CI run, such as the legs of a matrix
                                   env: PROBARA_MACHINE
                                   default: detected from the CI
  --variant <name>                 What tells these executions from others of the same tests, such
                                   as linux or node-24: they are never compared with each other
                                   env: PROBARA_VARIANT
  --codeowners <path>              CODEOWNERS file the owners of each test file come from
                                   env: PROBARA_CODEOWNERS
                                   default: the CODEOWNERS file GitHub or GitLab reads
  --no-source                      Send no run source (branch, commit, build URL)
  --[no-]create-missing-cases      Create a case for a test that matches none
                                   env: PROBARA_CREATE_MISSING_CASES
                                   default: true
  --suite-ulid <ulid>              Suite that created cases go under
                                   env: PROBARA_SUITE_ULID
                                   default: the project root
  --[no-]close-run                 Close the run after the import
                                   env: PROBARA_CLOSE_RUN
                                   default: true for a new run, false for an existing one
                                   (--run-ulid)
  --status-mapping <from=to>       Send the results of a status, or of a word of the report such as
                                   error, with the slug of another, such as failed=known_issue
                                   (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_MAPPING
  --status-filter <status>         Send no result with this status (its slug), after
                                   --status-mapping (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_FILTER
  --assign-failed-to <email>       Assign failed results without an assignee to this member, in turn
                                   (repeatable, or comma-separated)
                                   env: PROBARA_ASSIGN_FAILED_TO
  --root-dir <dir>                 Directory the file paths of automation keys are relative to
                                   default: the current directory
  --fail-on-failed-tests           Exit 3 for a failed or blocked test, or an unhandled error left
                                   out
  --quarantine <mode>              Whether the failure of a test quarantined in Probara leaves the
                                   exit code alone; dry-run only says what it would do
                                   values: on, off, dry-run
                                   env: PROBARA_QUARANTINE
                                   default: on, when the project uses it
  --allow-empty                    Exit 0 when no file matches, instead of 2
  --failed-tests-exit-code <code>  Exit code the test command ends with when tests fail, such as 2
                                   for make: any other one is never excused
                                   default: what the tool of the reports exits with
  --test-exit-code <code>          What the test command exited with: exit with it, unless only
                                   tests quarantined in Probara explain it
                                   env: PROBARA_TEST_EXIT_CODE
  --dry-run                        Print what would be sent, and send nothing (no token needed);
                                   with --fail-on-failed-tests, exit as quarantine says, which needs
                                   the token to read it
  --results-file <path>            JSON file the results that were not sent are written to
                                   env: PROBARA_RESULTS_FILE
  --summary-file <path>            JSON file the summary of the command is written to, the same as
                                   --json
  --timeout <ms>                   Timeout of one HTTP attempt, in milliseconds
                                   default: 30000
  --max-retries <n>                Retries of a failed request, 0 to 10
                                   default: 4
  --chunk-size <n>                 Results per report request, 1 to 500
                                   default: 500
  --json                           Print a JSON summary on stdout
  --debug                          Log every request
                                   env: PROBARA_DEBUG
                                   default: false
  -h, --help                       Show this help

Environment:
  PROBARA_API_TOKEN     The API token (required). There is no flag for it: a command line leaks.
  PROBARA_GITHUB_TOKEN  Else GITHUB_TOKEN. Without PROBARA_API_TOKEN, reports a pull request from a
                        fork in GitHub Actions, when the project takes them.
  PROBARA_ENABLED       false turns reporting off: nothing is sent. The files are still read, so a
                        missing or invalid file exits 2, and --fail-on-failed-tests still exits 3
                        when a test failed or an unhandled error was left out.

Exit codes:
  0                             Done (reported, created or closed); or disabled by
                                PROBARA_ENABLED=false; or a dry run. With --fail-on-failed-tests,
                                dry run included: no test failed, or only tests quarantined in
                                Probara did.
  1                             Reporting to Probara failed (a failed or partial report, invalid
                                results, failed uploads, a failed close). Read the log before
                                re-running: a re-run creates a new run unless --run-ulid is given,
                                and results sent again into the same run are recorded again (each
                                run case keeps the last outcome).
  2                             Usage, configuration or input error (unknown option, invalid value,
                                not configured, no file matched, a file that is not valid Cucumber
                                JSON, a feature file that does not parse). Nothing was sent.
  3                             A test that is not quarantined failed or was blocked, or something
                                failed outside the tests (an unhandled error, a hook, a file that
                                could not run), or Probara could not say which tests are
                                quarantined; and --fail-on-failed-tests was given. Codes 1 and 2
                                win.
  the code of --test-exit-code  The test command failed, and quarantined tests alone do not explain
                                it: another test failed, no test of the reports did, the code is not
                                the one its tool has for failed tests, or a report is missing. Code
                                2 wins.
```

### What it does

1. Expands every path: a file, a directory (every `*.json` beneath it) or a glob. One file that is
   not a Cucumber JSON report (an array of features) stops the command before anything is sent
   (exit 2).
2. Reads each feature file the report names, under `--root-dir`, with the Gherkin parser. A file
   that does not parse stops the command before anything is sent (exit 2). A file that is not there
   is noted once, and its scenarios are keyed by the names in the report.
3. Makes one result of each scenario, and one of each row of a Scenario Outline, keyed as
   [`probara sync gherkin`](gherkin.md#keys) keys it. Each step becomes a result step with its
   keyword, status, duration and data; the Background steps sit under one `Background` step. The
   status mapping is in [Cucumber results](gherkin.md#cucumber-results). Attachments in the report
   (`embeddings`) are not sent.
4. Sends the results as `import junit` does: one run, [in chunks](network.md#chunks-and-ordering),
   with the same run, project, dry-run and JSON options.

### Examples

For results with their attachments, sent at the end of the run, run cucumber-js with [`@probara/cucumber-reporter`](https://github.com/cynch-me/probara-sdk/blob/main/packages/cucumber-reporter/README.md) instead of the JSON formatter and the import below.

Run cucumber-js with its JSON formatter, then import the report:

```bash
npx cucumber-js --format json:results/cucumber.json
probara import cucumber results/cucumber.json
```

Name the new run, and tag it:

```bash
probara import cucumber results/cucumber.json --run-name "Checkout BDD" --tag bdd
```

Fail the step when a scenario failed, after the results were sent ([exit codes](exit-codes.md)):

```bash
probara import cucumber results/cucumber.json --fail-on-failed-tests # exit 3
```

See what would be sent, as JSON, without a token ([debugging](debugging.md#dry-run)):

```bash
probara import cucumber results/cucumber.json --dry-run --json
```

## `probara import bazel`

<!-- help: import bazel -->

```text
Usage: probara import bazel [options] <paths...>

Import the tests of a Bazel build from its build events.

Each path is a build event file, or a glob: JSON (--build_event_json_file) or binary
(--build_event_binary_file). The test.xml of every attempt it names is read, so run it on the
machine of the build; with remote execution, build with --remote_download_regex=.*/test.xml.

A target from the cache did not run: its results are not reported. A test without a file has its
target as the file, and its code owners are those of the package of the target. A target without a
test.xml is one test.

With --fail-on-failed-tests, a test quarantined in Probara does not fail the command: the exit code
is 0 when every failure is quarantined, nothing else failed and Probara recorded them.
--test-exit-code does the same with the exit code of the test command, so a crash its report does
not show still fails the job.

Example:
  bazel test //... --build_event_json_file=bep.json || true
  probara import bazel bep.json --fail-on-failed-tests

Options:
  --project <code>                 Project code, such as SHOP
                                   env: PROBARA_PROJECT
  --projects <code>                Another project whose cases results may go to, each in its own
                                   run (repeatable, or comma-separated)
                                   env: PROBARA_PROJECTS
  --base-url <url>                 Probara URL
                                   env: PROBARA_BASE_URL
                                   default: https://app.probara.net
  --run-ulid <ulid>                An existing run: import into it instead of creating one, or close
                                   it
                                   env: PROBARA_RUN_ULID
  --run-ulids <code=ulid>          An existing run of a project to import into, such as WEB=<ulid>
                                   (repeatable, or comma-separated)
                                   env: PROBARA_RUN_ULIDS
  --run-name <name>                Name of a new run
                                   env: PROBARA_RUN_NAME
                                   default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>         Description of a new run
                                   env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>          Environment of a new run
                                   env: PROBARA_ENVIRONMENT_ID
  --environment <name>             Environment of a new run by name
                                   env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>            Milestone of a new run
                                   env: PROBARA_MILESTONE_ID
  --milestone <ref>                Milestone of a new run by display id (M-3) or name
                                   env: PROBARA_MILESTONE
  --plan <ref>                     Test plan of a new run by display id (PLAN-2) or name
                                   env: PROBARA_PLAN
  --configuration <ulid>           Configuration of a new run (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>     Configuration of a new run by name, such as Browser=Chrome
                                   (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATIONS
  --tag <tag>                      Tag of a new run (repeatable, or comma-separated)
                                   env: PROBARA_RUN_TAGS
  --branch <name>                  Branch of the run source
                                   env: PROBARA_BRANCH
                                   default: detected from the CI
  --commit <sha>                   Commit of the run source
                                   env: PROBARA_COMMIT
                                   default: detected from the CI
  --build-url <url>                CI build URL of the run source
                                   env: PROBARA_BUILD_URL
                                   default: detected from the CI
  --repository <owner/name>        Repository of the run source
                                   env: PROBARA_REPOSITORY
                                   default: detected from the CI, then from git
  --commit-author <name>           Author of the commit
                                   env: PROBARA_COMMIT_AUTHOR
                                   default: detected from the CI, then from git
  --pull-request-number <number>   Pull request the results are for
                                   env: PROBARA_PULL_REQUEST_NUMBER
                                   default: detected from the CI
  --pull-request-url <url>         Page of the pull request
                                   env: PROBARA_PULL_REQUEST_URL
                                   default: detected from the CI
  --workflow <name>                CI workflow (pipeline) of the results
                                   env: PROBARA_WORKFLOW
                                   default: detected from the CI
  --job <name>                     CI job of the results
                                   env: PROBARA_CI_JOB
                                   default: detected from the CI
  --job-url <url>                  Page of the CI job
                                   env: PROBARA_CI_JOB_URL
                                   default: detected from the CI
  --ci-run-id <id>                 CI run of the results, the same in every job of it
                                   env: PROBARA_CI_RUN_ID
                                   default: detected from the CI
  --machine <id>                   What tells this execution of the job from the others of the same
                                   CI run, such as the legs of a matrix
                                   env: PROBARA_MACHINE
                                   default: detected from the CI
  --variant <name>                 What tells these executions from others of the same tests, such
                                   as linux or node-24: they are never compared with each other
                                   env: PROBARA_VARIANT
  --codeowners <path>              CODEOWNERS file the owners of each test file come from
                                   env: PROBARA_CODEOWNERS
                                   default: the CODEOWNERS file GitHub or GitLab reads
  --no-source                      Send no run source (branch, commit, build URL)
  --[no-]create-missing-cases      Create a case for a test that matches none
                                   env: PROBARA_CREATE_MISSING_CASES
                                   default: true
  --suite-ulid <ulid>              Suite that created cases go under
                                   env: PROBARA_SUITE_ULID
                                   default: the project root
  --[no-]close-run                 Close the run after the import
                                   env: PROBARA_CLOSE_RUN
                                   default: true for a new run, false for an existing one
                                   (--run-ulid)
  --[no-]attachments               Upload the files the reports reference
                                   env: PROBARA_UPLOAD_ATTACHMENTS
                                   default: true
  --attach-output                  Also attach each testcase's system-out and system-err as text
                                   files
  --dialect <name>                 JUnit dialect of every file, instead of detecting it per file
                                   values: auto, jest, pytest, playwright, surefire, gotestsum,
                                   cypress-junit, vitest, generic
                                   default: auto
  --error-status <status>          Status of a testcase with an <error>
                                   values: failed, blocked
                                   default: failed
  --status-mapping <from=to>       Send the results of a status, or of a word of the report such as
                                   error, with the slug of another, such as failed=known_issue
                                   (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_MAPPING
  --status-filter <status>         Send no result with this status (its slug), after
                                   --status-mapping (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_FILTER
  --assign-failed-to <email>       Assign failed results without an assignee to this member, in turn
                                   (repeatable, or comma-separated)
                                   env: PROBARA_ASSIGN_FAILED_TO
  --root-dir <dir>                 Directory the file paths of automation keys are relative to
                                   default: the current directory
  --fail-on-failed-tests           Exit 3 for a failed or blocked test, or an unhandled error left
                                   out
  --quarantine <mode>              Whether the failure of a test quarantined in Probara leaves the
                                   exit code alone; dry-run only says what it would do
                                   values: on, off, dry-run
                                   env: PROBARA_QUARANTINE
                                   default: on, when the project uses it
  --allow-empty                    Exit 0 when no file matches, instead of 2
  --failed-tests-exit-code <code>  Exit code the test command ends with when tests fail, such as 2
                                   for make: any other one is never excused
                                   default: what the tool of the reports exits with
  --test-exit-code <code>          What the test command exited with: exit with it, unless only
                                   tests quarantined in Probara explain it
                                   env: PROBARA_TEST_EXIT_CODE
  --dry-run                        Print what would be sent, and send nothing (no token needed);
                                   with --fail-on-failed-tests, exit as quarantine says, which needs
                                   the token to read it
  --results-file <path>            JSON file the results that were not sent are written to
                                   env: PROBARA_RESULTS_FILE
  --summary-file <path>            JSON file the summary of the command is written to, the same as
                                   --json
  --timeout <ms>                   Timeout of one HTTP attempt, in milliseconds
                                   default: 30000
  --max-retries <n>                Retries of a failed request, 0 to 10
                                   default: 4
  --chunk-size <n>                 Results per report request, 1 to 500
                                   default: 500
  --attachment-concurrency <n>     Results whose attachments upload at the same time, 1 to 8
                                   default: 2
  --json                           Print a JSON summary on stdout
  --debug                          Log every request
                                   env: PROBARA_DEBUG
                                   default: false
  -h, --help                       Show this help

Environment:
  PROBARA_API_TOKEN     The API token (required). There is no flag for it: a command line leaks.
  PROBARA_GITHUB_TOKEN  Else GITHUB_TOKEN. Without PROBARA_API_TOKEN, reports a pull request from a
                        fork in GitHub Actions, when the project takes them.
  PROBARA_ENABLED       false turns reporting off: nothing is sent. The files are still read, so a
                        missing or invalid file exits 2, and --fail-on-failed-tests still exits 3
                        when a test failed or an unhandled error was left out.

Exit codes:
  0                             Done (reported, created or closed); or disabled by
                                PROBARA_ENABLED=false; or a dry run. With --fail-on-failed-tests,
                                dry run included: no test failed, or only tests quarantined in
                                Probara did.
  1                             Reporting to Probara failed (a failed or partial report, invalid
                                results, failed uploads, a failed close). Read the log before
                                re-running: a re-run creates a new run unless --run-ulid is given,
                                and results sent again into the same run are recorded again (each
                                run case keeps the last outcome).
  2                             Usage, configuration or input error (unknown option, invalid value,
                                not configured, no file matched, a file that is not a build event
                                file). Nothing was sent.
  3                             A test that is not quarantined failed or was blocked, or something
                                failed outside the tests (an unhandled error, a hook, a file that
                                could not run), or Probara could not say which tests are
                                quarantined; and --fail-on-failed-tests was given. Codes 1 and 2
                                win.
  the code of --test-exit-code  The test command failed, and quarantined tests alone do not explain
                                it: another test failed, no test of the reports did, the code is not
                                the one its tool has for failed tests, or a report is missing. Code
                                2 wins.
```

### What it does

1. Reads the build event file, in JSON or in binary. A file that stops before the end of the build
   is read up to there, and counts as a failure outside the tests.
2. Reads the `test.xml` of each attempt, with the same rules as [`import junit`](junit.md). A flaky
   target has one result per attempt, and its last attempt says how it ended.
3. Gives a test without a file its target as the file: `//shop:cart_test` makes the key
   `shop:cart_test > Cart > pays`, so two targets that share a class keep their tests apart.
4. Leaves out the targets whose result came from the cache, on this machine or remote: they did not
   run in this build. A note says how many.
5. Reports a target whose `test.xml` is not on this machine, or that wrote none, as one test named
   after the target. With remote execution, build with `--remote_download_regex=.*/test.xml`.

A target that did not build, an analysis error and a build that was interrupted are no test: they
fail `--fail-on-failed-tests`, and quarantine never excuses them.

### Examples

```bash
probara import bazel bep.json
probara import bazel bep.json --fail-on-failed-tests # exit 3
```

## `probara import xcresult`

<!-- help: import xcresult -->

```text
Usage: probara import xcresult [options] <paths...>

Import the tests of Xcode result bundles.

Each path is an .xcresult bundle, a directory (every bundle beneath it) or a glob. A bundle is read
with xcresulttool, which needs macOS and Xcode 16 or later. Anywhere else, give the JSON it writes:
xcrun xcresulttool get test-results tests --path App.xcresult > tests.json.

The xUnit files of swift test --xunit-output are JUnit files: probara import junit reads them, with
the same names.

Neither says where a test is declared: the .swift files under --root-dir (at most 5,000, without
build folders) are read to send its file and its code owners. Run the import in the checkout of the
tests.

With --fail-on-failed-tests, a test quarantined in Probara does not fail the command: the exit code
is 0 when every failure is quarantined, nothing else failed and Probara recorded them.
--test-exit-code does the same with the exit code of the test command, so a crash its report does
not show still fails the job.

Example:
  probara import xcresult build/App.xcresult --fail-on-failed-tests

Options:
  --project <code>                 Project code, such as SHOP
                                   env: PROBARA_PROJECT
  --projects <code>                Another project whose cases results may go to, each in its own
                                   run (repeatable, or comma-separated)
                                   env: PROBARA_PROJECTS
  --base-url <url>                 Probara URL
                                   env: PROBARA_BASE_URL
                                   default: https://app.probara.net
  --run-ulid <ulid>                An existing run: import into it instead of creating one, or close
                                   it
                                   env: PROBARA_RUN_ULID
  --run-ulids <code=ulid>          An existing run of a project to import into, such as WEB=<ulid>
                                   (repeatable, or comma-separated)
                                   env: PROBARA_RUN_ULIDS
  --run-name <name>                Name of a new run
                                   env: PROBARA_RUN_NAME
                                   default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>         Description of a new run
                                   env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>          Environment of a new run
                                   env: PROBARA_ENVIRONMENT_ID
  --environment <name>             Environment of a new run by name
                                   env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>            Milestone of a new run
                                   env: PROBARA_MILESTONE_ID
  --milestone <ref>                Milestone of a new run by display id (M-3) or name
                                   env: PROBARA_MILESTONE
  --plan <ref>                     Test plan of a new run by display id (PLAN-2) or name
                                   env: PROBARA_PLAN
  --configuration <ulid>           Configuration of a new run (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>     Configuration of a new run by name, such as Browser=Chrome
                                   (repeatable, or comma-separated)
                                   env: PROBARA_CONFIGURATIONS
  --tag <tag>                      Tag of a new run (repeatable, or comma-separated)
                                   env: PROBARA_RUN_TAGS
  --branch <name>                  Branch of the run source
                                   env: PROBARA_BRANCH
                                   default: detected from the CI
  --commit <sha>                   Commit of the run source
                                   env: PROBARA_COMMIT
                                   default: detected from the CI
  --build-url <url>                CI build URL of the run source
                                   env: PROBARA_BUILD_URL
                                   default: detected from the CI
  --repository <owner/name>        Repository of the run source
                                   env: PROBARA_REPOSITORY
                                   default: detected from the CI, then from git
  --commit-author <name>           Author of the commit
                                   env: PROBARA_COMMIT_AUTHOR
                                   default: detected from the CI, then from git
  --pull-request-number <number>   Pull request the results are for
                                   env: PROBARA_PULL_REQUEST_NUMBER
                                   default: detected from the CI
  --pull-request-url <url>         Page of the pull request
                                   env: PROBARA_PULL_REQUEST_URL
                                   default: detected from the CI
  --workflow <name>                CI workflow (pipeline) of the results
                                   env: PROBARA_WORKFLOW
                                   default: detected from the CI
  --job <name>                     CI job of the results
                                   env: PROBARA_CI_JOB
                                   default: detected from the CI
  --job-url <url>                  Page of the CI job
                                   env: PROBARA_CI_JOB_URL
                                   default: detected from the CI
  --ci-run-id <id>                 CI run of the results, the same in every job of it
                                   env: PROBARA_CI_RUN_ID
                                   default: detected from the CI
  --machine <id>                   What tells this execution of the job from the others of the same
                                   CI run, such as the legs of a matrix
                                   env: PROBARA_MACHINE
                                   default: detected from the CI
  --variant <name>                 What tells these executions from others of the same tests, such
                                   as linux or node-24: they are never compared with each other
                                   env: PROBARA_VARIANT
  --codeowners <path>              CODEOWNERS file the owners of each test file come from
                                   env: PROBARA_CODEOWNERS
                                   default: the CODEOWNERS file GitHub or GitLab reads
  --no-source                      Send no run source (branch, commit, build URL)
  --[no-]create-missing-cases      Create a case for a test that matches none
                                   env: PROBARA_CREATE_MISSING_CASES
                                   default: true
  --suite-ulid <ulid>              Suite that created cases go under
                                   env: PROBARA_SUITE_ULID
                                   default: the project root
  --[no-]close-run                 Close the run after the import
                                   env: PROBARA_CLOSE_RUN
                                   default: true for a new run, false for an existing one
                                   (--run-ulid)
  --status-mapping <from=to>       Send the results of a status, or of a word of the report such as
                                   error, with the slug of another, such as failed=known_issue
                                   (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_MAPPING
  --status-filter <status>         Send no result with this status (its slug), after
                                   --status-mapping (repeatable, or comma-separated)
                                   env: PROBARA_STATUS_FILTER
  --assign-failed-to <email>       Assign failed results without an assignee to this member, in turn
                                   (repeatable, or comma-separated)
                                   env: PROBARA_ASSIGN_FAILED_TO
  --root-dir <dir>                 Directory the file paths of automation keys are relative to
                                   default: the current directory
  --fail-on-failed-tests           Exit 3 for a failed or blocked test, or an unhandled error left
                                   out
  --quarantine <mode>              Whether the failure of a test quarantined in Probara leaves the
                                   exit code alone; dry-run only says what it would do
                                   values: on, off, dry-run
                                   env: PROBARA_QUARANTINE
                                   default: on, when the project uses it
  --allow-empty                    Exit 0 when no file matches, instead of 2
  --failed-tests-exit-code <code>  Exit code the test command ends with when tests fail, such as 2
                                   for make: any other one is never excused
                                   default: what the tool of the reports exits with
  --test-exit-code <code>          What the test command exited with: exit with it, unless only
                                   tests quarantined in Probara explain it
                                   env: PROBARA_TEST_EXIT_CODE
  --dry-run                        Print what would be sent, and send nothing (no token needed);
                                   with --fail-on-failed-tests, exit as quarantine says, which needs
                                   the token to read it
  --results-file <path>            JSON file the results that were not sent are written to
                                   env: PROBARA_RESULTS_FILE
  --summary-file <path>            JSON file the summary of the command is written to, the same as
                                   --json
  --timeout <ms>                   Timeout of one HTTP attempt, in milliseconds
                                   default: 30000
  --max-retries <n>                Retries of a failed request, 0 to 10
                                   default: 4
  --chunk-size <n>                 Results per report request, 1 to 500
                                   default: 500
  --json                           Print a JSON summary on stdout
  --debug                          Log every request
                                   env: PROBARA_DEBUG
                                   default: false
  -h, --help                       Show this help

Environment:
  PROBARA_API_TOKEN     The API token (required). There is no flag for it: a command line leaks.
  PROBARA_GITHUB_TOKEN  Else GITHUB_TOKEN. Without PROBARA_API_TOKEN, reports a pull request from a
                        fork in GitHub Actions, when the project takes them.
  PROBARA_ENABLED       false turns reporting off: nothing is sent. The files are still read, so a
                        missing or invalid file exits 2, and --fail-on-failed-tests still exits 3
                        when a test failed or an unhandled error was left out.

Exit codes:
  0                             Done (reported, created or closed); or disabled by
                                PROBARA_ENABLED=false; or a dry run. With --fail-on-failed-tests,
                                dry run included: no test failed, or only tests quarantined in
                                Probara did.
  1                             Reporting to Probara failed (a failed or partial report, invalid
                                results, failed uploads, a failed close). Read the log before
                                re-running: a re-run creates a new run unless --run-ulid is given,
                                and results sent again into the same run are recorded again (each
                                run case keeps the last outcome).
  2                             Usage, configuration or input error (unknown option, invalid value,
                                not configured, no bundle matched, a bundle xcresulttool cannot
                                read, a bundle anywhere but on macOS). Nothing was sent.
  3                             A test that is not quarantined failed or was blocked, or something
                                failed outside the tests (an unhandled error, a hook, a file that
                                could not run), or Probara could not say which tests are
                                quarantined; and --fail-on-failed-tests was given. Codes 1 and 2
                                win.
  the code of --test-exit-code  The test command failed, and quarantined tests alone do not explain
                                it: another test failed, no test of the reports did, the code is not
                                the one its tool has for failed tests, or a report is missing. Code
                                2 wins.
```

### What it does

- A test is named by its target and suite, then its function: `ShopTests.CartTests > testPays()`.
- With test repetition (`-retry-tests-on-failure`), each repetition is an attempt of the test, and the
  last one says how it ended.
- When a test ran on several devices or test plan configurations, each is a parameter of the test
  (`device`, `configuration`), and each has its own result.
- An expected failure (`XCTExpectFailure`, `withKnownIssue`) is a pass.
- A crash or an error outside a test, such as the ones under **System Failures**, fails
  `--fail-on-failed-tests`, and quarantine never excuses it.

### Examples

Import the JSON that `xcresulttool` wrote on the Mac, from any machine:

```bash
probara import xcresult tests.json
```

## `probara validate junit`

<!-- help: validate junit -->

```text
Usage: probara validate junit [options] <paths...>

Check JUnit files before importing them.

Each path is a file, a directory (every *.xml beneath it) or a glob. Prints whether each file can be
imported, and warns about what makes its results worse: tests without a name, a time, a timestamp or
a file, tests that share a name, and counts that do not add up. Nothing is sent, and no token is
needed.

A timestamp in the future, or over an hour, 24 hours or 30 days old, is a warning too: Probara
compares the runs of a test by when it ran.

Options:
  --json      Print a JSON summary on stdout
  -h, --help  Show this help

Exit codes:
  0  Every file can be imported; the warnings say what would make its results better.
  2  A file is not a report of the format, or cannot be read; or a usage error (unknown option, no
     file matched).
```

### Examples

<!-- output: validate -->

```text
$ probara validate junit junit.xml
junit.xml: valid (jest, 10 tests)
  warning: 10 testcases without a file: they have no owners and no link to the code
```

A file that cannot be imported makes the command exit 2:

```bash
probara validate junit broken.xml # exit 2
```

## `probara validate bazel`

<!-- help: validate bazel -->

```text
Usage: probara validate bazel [options] <paths...>

Check Bazel build event files before importing them.

Each path is a build event file, or a glob: JSON (--build_event_json_file) or binary
(--build_event_binary_file). Prints how many tests each file gives, with the test.xml files it
names, and warns about what the import would do without: a target without a test.xml, a target from
the cache, a cut file, a failure outside the tests. Nothing is sent, and no token is needed.

A timestamp in the future, or over an hour, 24 hours or 30 days old, is a warning too: Probara
compares the runs of a test by when it ran.

Options:
  --json      Print a JSON summary on stdout
  -h, --help  Show this help

Exit codes:
  0  Every file can be imported; the warnings say what would make its results better.
  2  A file is not a report of the format, or cannot be read; or a usage error (unknown option, no
     file matched).
```

### Examples

```bash
probara validate bazel bep.json
```

## `probara run create`

<!-- help: run create -->

```text
Usage: probara run create [options]

Create a run for sharded CI and print its ULID.

Create the run once, before the shards: pass its ULID to every shard as PROBARA_RUN_ULID, and close
it with probara run close once every shard reported. On success stdout holds the ULID alone. Assign
it first, then export it: an export with the command inside exits 0 even when the creation failed.

Example:
  PROBARA_RUN_ULID=$(probara run create --run-name "Nightly")
  export PROBARA_RUN_ULID

Options:
  --project <code>              Project code, such as SHOP
                                env: PROBARA_PROJECT
  --base-url <url>              Probara URL
                                env: PROBARA_BASE_URL
                                default: https://app.probara.net
  --run-name <name>             Name of a new run
                                env: PROBARA_RUN_NAME
                                default: the CI build name, else "Automated run <date> UTC"
  --run-description <text>      Description of a new run
                                env: PROBARA_RUN_DESCRIPTION
  --environment-id <ulid>       Environment of a new run
                                env: PROBARA_ENVIRONMENT_ID
  --environment <name>          Environment of a new run by name
                                env: PROBARA_ENVIRONMENT
  --milestone-id <ulid>         Milestone of a new run
                                env: PROBARA_MILESTONE_ID
  --milestone <ref>             Milestone of a new run by display id (M-3) or name
                                env: PROBARA_MILESTONE
  --plan <ref>                  Test plan of a new run by display id (PLAN-2) or name
                                env: PROBARA_PLAN
  --configuration <ulid>        Configuration of a new run (repeatable, or comma-separated)
                                env: PROBARA_CONFIGURATION_ULIDS
  --configuration-value <pair>  Configuration of a new run by name, such as Browser=Chrome
                                (repeatable, or comma-separated)
                                env: PROBARA_CONFIGURATIONS
  --tag <tag>                   Tag of a new run (repeatable, or comma-separated)
                                env: PROBARA_RUN_TAGS
  --branch <name>               Branch of the run source
                                env: PROBARA_BRANCH
                                default: detected from the CI
  --commit <sha>                Commit of the run source
                                env: PROBARA_COMMIT
                                default: detected from the CI
  --build-url <url>             CI build URL of the run source
                                env: PROBARA_BUILD_URL
                                default: detected from the CI
  --no-source                   Send no run source (branch, commit, build URL)
  --timeout <ms>                Timeout of one HTTP attempt, in milliseconds
                                default: 30000
  --max-retries <n>             Retries of a failed request, 0 to 10
                                default: 4
  --json                        Print a JSON summary on stdout
  --debug                       Log every request
                                env: PROBARA_DEBUG
                                default: false
  -h, --help                    Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done (reported, created or closed); or disabled by PROBARA_ENABLED=false; or a dry run.
  1  Reporting to Probara failed (the create or the close failed). Read the log before re-running: a
     failed create may have created a run.
  2  Usage, configuration or input error (unknown option, invalid value, not configured, no file
     matched, invalid XML). Nothing was sent.
```

On success, stdout holds the ULID and nothing else, so a shell can capture it. Assign it on its own
line, then export it. `export PROBARA_RUN_ULID=$(...)` would hide a failed creation, because the
exit status of `export` is 0 whatever the command inside returned.

```bash
PROBARA_RUN_ULID=$(probara run create --run-name "Nightly")
export PROBARA_RUN_ULID
probara import junit shards/shard-1/junit.xml
probara import junit shards/shard-2/junit.xml
probara run close
```

<!-- output: stdout -->

```text
$ probara run create --run-name "Nightly"
01J9Z3K4M5N6P7Q8R9S0T1V2W3
```

- The run is an empty **automated** run: it is created without cases (`automated: true`), and each
  import adds the cases it reports. A manual run created in the Probara app still needs its cases.
  It needs a Probara version that accepts automated runs; an older one answers 422
  `validation_failed` (exit 1).
- The run gets the name, tags, environment, milestone, configurations and CI source that a run
  created by `import junit` would get.
- `run create` refuses to run when `PROBARA_RUN_ULID` is already set (exit 2): the job already has
  a run, and a second one is almost certainly a mistake.
- With `--json`, stdout holds `{ "status": "created", "run": { ... } }` instead of the bare ULID.
- With `PROBARA_ENABLED=false`, nothing is created, stdout is empty and the exit code is 0 (a
  usage error still exits 2).
- When the creation failed after the request may have reached Probara (a network error, a timeout
  or a 5xx), the log says so and links the project's runs: check them before you create another.

## `probara run close`

<!-- help: run close -->

```text
Usage: probara run close [options]

Close a run once every shard reported into it.

Closes the run of --run-ulid (PROBARA_RUN_ULID). Without one, in GitHub Actions, it closes the run
the jobs of its workflow run reported into. That is only needed when the jobs leave it open
(PROBARA_CLOSE_RUN=false): run it in a final job, with needs on every test job and if: always(). A
job that reports after it opens the run again.

A run that is already closed (or aborted) counts as closed: the exit code is 0.

Options:
  --project <code>   Project code, such as SHOP
                     env: PROBARA_PROJECT
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --run-ulid <ulid>  An existing run: import into it instead of creating one, or close it
                     env: PROBARA_RUN_ULID
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print a JSON summary on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done (reported, created or closed); or disabled by PROBARA_ENABLED=false; or a dry run.
  1  Reporting to Probara failed (the create or the close failed). Read the log before re-running: a
     failed create may have created a run.
  2  Usage, configuration or input error (unknown option, invalid value, not configured, no file
     matched, invalid XML). Nothing was sent.
```

```bash
probara run close --run-ulid 01J9Z3K4M5N6P7Q8R9S0T1V2W3
PROBARA_RUN_ULID=01J9Z3K4M5N6P7Q8R9S0T1V2W3 probara run close --json
```

<!-- output: stdout -->

```text
$ probara run close --run-ulid 01J9Z3K4M5N6P7Q8R9S0T1V2W3 --json
{
  "status": "closed",
  "run": {
    "ulid": "01J9Z3K4M5N6P7Q8R9S0T1V2W3",
    "displayId": "R-1",
    "state": "closed",
    "url": "https://app.probara.net/projects/SHOP/runs/R-1"
  }
}
```

- The project is required too: it builds the link to the run in the log.
- In GitHub Actions, without a run ULID, the command sends Probara a report of no results that
  closes the run of the workflow run (its repository, run id and attempt): the run every job
  reported into without a ULID ([GitHub Actions](ci/github-actions.md#parallel-jobs-one-run)).
  Elsewhere, a missing run is a configuration error (exit 2).
- A run that is already closed or aborted is not an error: the command logs it and exits 0, and
  `--json` prints `"status": "already_closed"`.
- A close that failed after the retries exits 1. The run stays open until you run the command
  again or close it in Probara.

## `probara sync gherkin`

<!-- help: sync gherkin -->

```text
Usage: probara sync gherkin [options] <globs...>

Sync the Gherkin scenarios of .feature files with the synced cases of a project.

Each argument is a file, a directory (every .feature file beneath it) or a glob, relative to the
current directory: quote globs so the shell leaves them to probara. Every file is parsed with the
Gherkin parser before anything is sent: one that does not parse sends nothing. Paths are relative to
--root-dir, which should be the repository root so the file links open.

Each scenario is keyed <path> > <Feature> > <Scenario>. A synced case whose scenario is gone is
archived, never deleted, and only when its file matches one of the arguments: the cases of other
folders are left alone, so each folder can be synced by its own job. A scenario tagged @probara:<ID>
is bound to that case, and a case whose content did not change keeps its history when the scenario
moves.

Example:
  probara sync gherkin "features/**/*.feature" --dry-run

Options:
  --project <code>     Project code, such as SHOP
                       env: PROBARA_PROJECT
  --base-url <url>     Probara URL
                       env: PROBARA_BASE_URL
                       default: https://app.probara.net
  --suite-ulid <ulid>  Suite that created cases go under
                       env: PROBARA_SUITE_ULID
                       default: the project root
  --root-dir <dir>     Directory the file paths of automation keys are relative to; the repository
                       root, so the file links open
                       default: the current directory
  --file-url <url>     Link of each scenario: {path} and {line} are filled in, such as
                       https://git.example.com/repo/blob/main/{path}#L{line}; only https links are
                       sent
                       default: the CI link of the file and line, when the CI is known
  --dry-run            Show what the sync would do, and write nothing; Probara computes the outcome,
                       so it needs the token and the project
  --timeout <ms>       Timeout of one HTTP attempt, in milliseconds
                       default: 30000
  --max-retries <n>    Retries of a failed request, 0 to 10
                       default: 4
  --json               Print a JSON summary on stdout
  --debug              Log every request
                       env: PROBARA_DEBUG
                       default: false
  -h, --help           Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: the scenarios were synced (with --dry-run, the outcome was computed and nothing was
     written); or disabled by PROBARA_ENABLED=false.
  1  Probara refused the sync, or could not be reached after the retries. A sync that Probara
     refuses writes nothing: fix the cause and run it again.
  2  Usage, configuration or input error (unknown option, invalid value, not configured, no file
     matched, a file that does not parse or is outside --root-dir, a step keyword that is not
     English, two scenarios with one automation key, more than 1,000 scenarios or 20 globs). Nothing
     was sent.
```

### What it does

1. Expands each argument as `import junit` does: a file, a directory (every `.feature` file beneath
   it) or a glob. When nothing matches, the command exits 2, so a typo never archives a folder.
2. Parses every file with the official Gherkin parser. A syntax error, a step keyword that is not
   English, a Feature or a scenario without a name, or a file outside `--root-dir` stops the command
   before anything is sent (exit 2), each named by `path:line`.
3. Keys every scenario `<path> > <Feature> > <Scenario>`. Two scenarios with one key stop the
   command, and both lines are named.
4. Sends the features, their scenarios and the scope of the arguments to Probara, which answers what
   each case became: created, updated, moved, restored, archived or unchanged. The summary counts
   them, and each created, updated, moved, restored or archived case has a line.
5. Probara changes the synced cases under the scope only. [Scope, moves and archives](gherkin.md#scope-and-archiving)
   say which cases a sync may touch.

### Examples

Sync every feature file, from the repository root (the default `--root-dir`):

```bash
probara sync gherkin "features/**/*.feature"
```

<!-- output: sync -->

```text
$ probara sync gherkin "features/**/*.feature"
[probara] Files: 2 feature files, 9 scenarios
[probara] Project: SHOP
[probara] Base URL: https://app.probara.net
[probara] Created 9, updated 0, moved 0, restored 0, archived 0, unchanged 0
[probara] created  SHOP-1  features/cart/cart.feature > Cart > Add a book
[probara] created  SHOP-2  features/checkout/pay.feature > Checkout > Pay with the saved card
[probara] created  SHOP-3  features/checkout/pay.feature > Checkout > Pay with <method>
[probara] created  SHOP-4  features/checkout/pay.feature > Checkout > Send the receipt
[probara] created  SHOP-5  features/checkout/pay.feature > Checkout > Refund a paid order
[probara] created  SHOP-6  features/checkout/pay.feature > Checkout > A declined card fails
[probara] created  SHOP-7  features/checkout/pay.feature > Checkout > A page with no step definition
[probara] created  SHOP-8  features/checkout/pay.feature > Checkout > A step that is still pending
[probara] created  SHOP-9  features/checkout/pay.feature > Checkout > A step that matches two definitions
```

One folder is one job's scope: sync it on its own, after a dry run that shows what would change:

```bash
probara sync gherkin "features/checkout/**/*.feature" --dry-run
probara sync gherkin "features/checkout/**/*.feature"
```

Link each scenario to a file template, when the CI is not one the CLI knows
([links](gherkin.md#links-to-the-files)):

```bash
probara sync gherkin "features/**/*.feature" --file-url "https://git.example.com/acme/shop/blob/main/{path}#L{line}"
```

See what the sync would send, as JSON ([debugging](debugging.md#dry-run)):

```bash
probara sync gherkin "features/**/*.feature" --dry-run --json
```

## `probara snap upload`

<!-- help: snap upload -->

```text
Usage: probara snap upload [options] <dir>...

Send the images of directories as the screenshots of a Snap build.

Every PNG, JPEG, WebP, AVIF and GIF under the directory, in its folders too, is one screenshot,
named by its path from the directory without the extension (checkout/cart.png is checkout/cart). A
cart.aria.yml is the ARIA snapshot of cart. --files and --ignore pick others, and texts such as
**/*.json, which keep their extension in the name. --browser, --viewport and --color-mode describe
them all; a checkout/cart.png.probara.json next to a file describes that one, and wins. Use it for
screenshots another tool took, such as the stories of a Storybook.

The build is the one of the commit and the branch the CI builds, or git has checked out (--commit
and --branch win). It is compared with the base branch of the pull request, else with the default
branch of the repository (--base-branch wins), or with --reference-branch or --reference-commit.
With --mode monitoring, it is compared with the latest accepted monitoring build of its name.

A folder a reporter saved its screenshots in (snapOutput or PROBARA_SNAP_OUTPUT) is sent as the
reporter would have sent it: the names, the tests, the texts, the traces and the options of the
build. Give the folder of every package at once: each build name is a build of its own, and
--build-name puts all in one.

The jobs of a run split with --shard join one build by their nonce, and the last shard completes it.
The machines of a run split with --parallel, and every job given a --nonce without a --shard, join
one build too, which waits for probara snap finalize.

Example:
  probara snap upload screenshots --browser chromium --viewport 1280x720
  probara snap upload screenshots --shard 2/3
  probara snap upload packages/*/.probara-snap

Options:
  --project <code>           Project code, such as SHOP
                             env: PROBARA_PROJECT
  --base-url <url>           Probara URL
                             env: PROBARA_BASE_URL
                             default: https://app.probara.net
  --build-name <name>        Name of the Snap build; all the directories go to it
                             env: PROBARA_SNAP_BUILD_NAME
                             default: default, or the name a run saved
  --nonce <nonce>            What the jobs of a run share, to join one build, which probara snap
                             finalize completes unless they send a --shard; the CI gives it with
                             --shard or --parallel
                             env: PROBARA_SNAP_NONCE
                             default: detected from the CI
  --base-branch <name>       Branch the Snap build is compared with
                             env: PROBARA_SNAP_BASE_BRANCH
                             default: the base of the pull request, else the default branch
  --pull-request <number>    Pull or merge request of the Snap build, or false for none
                             env: PROBARA_SNAP_PULL_REQUEST
                             default: detected from the CI
  --mode <mode>              ci compares the build with the git history, monitoring with the latest
                             accepted monitoring build of its name
                             values: ci, monitoring
                             env: PROBARA_SNAP_MODE
                             default: ci
  --subset                   These are a part of the screenshots: the others are skipped, not
                             removed, and the build is never a baseline
                             env: PROBARA_SNAP_SUBSET
  --reference-branch <name>  Branch to compare with instead of the base branch
                             env: PROBARA_SNAP_REFERENCE_BRANCH
  --reference-commit <sha>   Commit to compare with, a full SHA
                             env: PROBARA_SNAP_REFERENCE_COMMIT
  --diff <preset>            How the images are compared: strict, sensitive, standard, tolerant,
                             relaxed, or detectors as JSON; the diff of a .probara.json wins
                             env: PROBARA_SNAP_DIFF
                             default: the setting of the project
  --allow-empty              Send the build of a directory without screenshots too, which says that
                             every screenshot was removed
                             env: PROBARA_SNAP_ALLOW_EMPTY
  --files <glob>             Files to send, as a glob from the directory (repeatable)
                             default: every image and .aria.yml file, and what a run saved
  --ignore <glob>            Files to leave out, as a glob from the directory (repeatable)
  --base-name <name>         Name the screenshots had before, to compare them with it; {name} is the
                             name of each one
  --ignore-upload-failures   Exit 0 when the screenshots could not be sent
                             env: PROBARA_SNAP_IGNORE_UPLOAD_FAILURES
  --shard <index/total>      This job is one shard of a run split in total jobs, from 1, such as
                             2/3: the shards join one build by their nonce
  --parallel                 This job is one machine of a run split without a total: it joins the
                             build of the nonce, which probara snap finalize completes
  --browser <name>           Browser every screenshot was taken in, such as chromium
  --viewport <WxH>           Viewport every screenshot was taken at, such as 1280x720
  --color-mode <mode>        Color mode every screenshot was taken in
                             values: light, dark
  --run-ulid <ulid>          The run the build belongs to
                             env: PROBARA_RUN_ULID
  --branch <name>            Branch the screenshots are of
                             env: PROBARA_BRANCH
                             default: detected from the CI
  --commit <sha>             Commit the screenshots are of, a full SHA
                             env: PROBARA_COMMIT
                             default: detected from the CI
  --dry-run                  Print the name of each screenshot that would be sent, and send nothing
                             (no token needed)
  --timeout <ms>             Timeout of one HTTP attempt, in milliseconds
                             default: 30000
  --max-retries <n>          Retries of a failed request, 0 to 10
                             default: 4
  --json                     Print a JSON summary on stdout
  --debug                    Log every request
                             env: PROBARA_DEBUG
                             default: false
  -h, --help                 Show this help

Environment:
  PROBARA_API_TOKEN  The API token, or an upload key of the project. Without one, a GitHub Actions
                     job signs in itself: with the permission id-token: write, or as the pull
                     request of a fork. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: the screenshots are in the build; or a dry run; or the upload failed and
     --ignore-upload-failures was given; or disabled by PROBARA_ENABLED=false.
  1  An image file is not an image Probara takes (nothing was sent), or Probara refused the build or
     an upload (such as 409 past the plan's monthly screenshots), or could not be reached after the
     retries. The log says why.
  2  Usage, configuration or input error (unknown option, invalid value, not configured, no
     directory or a directory that is missing or holds no image, a file of a type Probara does not
     take, a .probara.json that cannot be used, a file a run saved that is missing or out of its
     folder, no full commit or no branch known). Nothing was sent.
```

Use it for screenshots a reporter did not take: a tool of its own, a design system, the stories of
a Storybook ([below](#storybook)). Every PNG, JPEG, WebP, AVIF and GIF under the directory, in its
folders too, is one screenshot of one build, named by its path from the directory without the
extension, with `/` between folders. A `.aria.yml` file is an ARIA snapshot, shown with the image of
the same name:

```text
screenshots/
  home.png             -> home
  checkout/cart.webp   -> checkout/cart
  checkout/cart.aria.yml -> checkout/cart, its ARIA snapshot
```

```bash
probara snap upload screenshots --browser chromium --viewport 1280x720
probara snap upload screenshots --base-branch develop --pull-request 40
```

- The name is what Probara compares a screenshot with across builds: keep the paths stable, and
  give each set of another browser, viewport or color mode its own command, with its flags, or its
  own build (`--build-name`).
- The commit, the branch and the pull request are the ones the CI builds, or the commit and the
  branch git has checked out. A flag wins over its variable, and the variable over the CI:
  `--commit` (`PROBARA_COMMIT`), `--branch` (`PROBARA_BRANCH`) and `--pull-request`
  (`PROBARA_SNAP_PULL_REQUEST`, a number, or `false` for none).
- Probara compares the build with the base branch: the one the pull request targets, else the default
  branch of the repository. Set another with `--base-branch` (`PROBARA_SNAP_BASE_BRANCH`). Run the
  command in the checkout: outside of one it warns, and the build may get no baseline.
- A run split in jobs sends one command per job: with `--shard 2/3` the jobs join one build by the
  nonce the CI gives, or the one of `--nonce`, and the last shard completes it.
- With `--parallel`, as the machines of a Cypress run, or with a `--nonce` (`PROBARA_SNAP_NONCE`)
  and no `--shard`, the build does not know how many jobs send to it: it waits for
  [`probara snap finalize`](#probara-snap-finalize), and expires without it.
- `--run-ulid` (`PROBARA_RUN_ULID`) links the build to the run of the same tests.
- Each screenshot names `@probara/cli` and its version as the tool that sent it.
- `--diff` (`PROBARA_SNAP_DIFF`) says how the images of the whole build are compared: a preset, or detectors as
  JSON (`'{"detectors":[{"colorThreshold":0.2,"minDiffArea":"4px"}]}'`). The `diff` of a `.probara.json` wins.
- `--mode`, `--subset`, `--reference-branch`, `--reference-commit` and `--parallel` are explained with
  whole jobs on the [CI page](ci/snap.md).
- `--ignore-upload-failures` (`PROBARA_SNAP_IGNORE_UPLOAD_FAILURES=true`) keeps the job green when
  Probara refuses the build or cannot be reached. A command that is wrong still exits 2.

### A directory without screenshots

It is an error (exit 2), since a wrong path is the usual cause. When there really is none left, `--allow-empty`
(`PROBARA_SNAP_ALLOW_EMPTY=true`) sends the build without them:

```bash
probara snap upload screenshots --allow-empty
```

It says that every screenshot of the baseline was removed: on a pull request the build waits for a review, and on
the default branch it is the next baseline. For a run that skips its visual tests, use [`probara snap skip`](#probara-snap-skip).

### Send what a run saved

A reporter with `snapOutput` (`PROBARA_SNAP_OUTPUT`) saves its screenshots in a folder. The command sends them as the
reporter would have: names, tests, tags, options, ARIA snapshots, texts, traces and the result of the tests. Name
the folders of several runs at once. Those with the same build name are one build:

```bash
probara snap upload packages/shop/.probara-snap packages/admin/.probara-snap
```

The log says which builds it sends, from which folders, and the package and the run that saved each one. A run is named by a digest of
its nonce: two of them in one build mean that the folder holds what an earlier run left.

A list (`build.probara.json`) that is damaged or missing, as when the run was stopped, a file it names that is missing, and one it
names outside of the folder, by its path or by a link, are errors (exit 2): nothing is sent. Run the tests again. Links that no list
names are not followed.

[Cached pipelines](ci/cached-pipelines.md) has whole jobs with Turborepo and Nx.

### Pick the files

`--files` and `--ignore` take globs from the directory, and repeat. Quote them. Without `--files`,
only images and ARIA snapshots are sent. Name the texts you want compared line by line, such as the
answer of an API or an email: `.txt`, `.log`, `.csv`, `.json`, `.yml`, `.xml`, `.html`, `.md`, `.css`
and `.js`, in UTF-8. A text keeps its extension in its name, and an empty one is left out. Any other
file that `--files` matches is an error. Each file can take up to 50 MiB.

```bash
probara snap upload screenshots --ignore "**/*-failed.png" --dry-run
```

`--dry-run` prints the name of each screenshot and sends nothing; with `--json`, the build and the
screenshots as they would be sent.

### Describe one screenshot

A JSON file next to a screenshot, named as it with `.probara.json` after (`cart.png.probara.json`),
says what that one is. Each field is optional, and wins over the flags:

```json
{
  "$schema": "https://unpkg.com/@probara/cli/schemas/snap-screenshot.schema.json",
  "name": "Cart",
  "description": "The cart with two items",
  "tags": ["checkout"],
  "browser": "webkit",
  "viewport": { "width": 390, "height": 844 },
  "colorMode": "dark",
  "url": "https://shop.example.com/cart",
  "baseName": "Basket",
  "diff": "sensitive",
  "locale": "es",
  "test": { "titlePath": ["Cart", "shows the items"], "file": "cart.spec.ts", "line": 12 }
}
```

- `$schema` is for your editor, which then completes and checks the fields. The schema is also in
  `node_modules/@probara/cli/schemas/snap-screenshot.schema.json`.
- `description` is a note of up to 2,000 characters shown in the review, and `tags` up to 50 tags of 128 characters.
- `baseName` is the name the screenshot had before, or a list of them in order: it is compared with
  the one the baseline holds, instead of counting as added.
- `diff` says how different the images must be to count as a change: `strict`, `sensitive`, `standard`,
  `tolerant`, `relaxed`, or `{ "detectors": [{ "colorThreshold": 0.2, "minDiffArea": "4px" }] }`. Without
  it, the setting of the project is used. It took the place of `threshold`, which is an error now.
- `mediaType` (`screen` or `print`), `locale`, `document` (the size of the whole page), `story`,
  `browserVersion` and `automationLibrary` (`{ "name", "version" }`) are taken too.
- `sdk` (`{ "name", "version" }`) is the package that writes the file, when a tool of yours does.
- `repeat`, from 0, tells apart the screenshots of a test you ran several times.
- `trace` is the path of the Playwright trace of the test, a ZIP of up to 50 MiB, from the directory of
  the screenshot.
- `"kind": "failure"` marks the screenshot of a failed test. It needs `test` with `titlePath`, `file`,
  `retry` and `retries`.
- `test` takes `automationKey`, `project` (of the runner), `caseDisplayIds`, `titlePath`, `file`, `line`, `column`, `tags`, `retry`,
  `retries`, `captureIndex` (the order of the screenshot in its test, from 0) and `annotations`: a list of
  `{ "type", "description", "file", "line" }`, of which only `type` is required.
- An ARIA snapshot takes the browser, the viewport and the test of the image of the same name. When the image has another
  name, `parentName` gives it: both need the same test, browser, viewport, color mode and `repeat`.
- A value of the wrong type is an error (exit 2) that names the file and the field. An unknown field
  is ignored, with a warning.

### Rename the screenshots

After you move or rename the files, `--base-name` says what they were called, with `{name}` for the
name each one has now:

```bash
probara snap upload screenshots --base-name "old-folder/{name}"
```

### Storybook

[`@probara/storybook`](https://github.com/cynch-me/probara-sdk/blob/main/packages/storybook/README.md)
takes and sends the stories with no script. Where it does not fit, capture the stories of a static
Storybook into a directory, then upload it. This script, with Playwright, takes one screenshot per story, named
`<title>/<story>` (`Components/Button/Primary`):

```js
// capture-stories.mjs
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium } from 'playwright';

const storybook = 'http://localhost:6006';
const { entries } = await (await fetch(`${storybook}/index.json`)).json();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
for (const story of Object.values(entries).filter((entry) => entry.type === 'story')) {
  await page.goto(`${storybook}/iframe.html?id=${story.id}&viewMode=story`);
  await page.waitForLoadState('networkidle');
  const path = `screenshots/${story.title}/${story.name}.png`;
  await mkdir(dirname(path), { recursive: true });
  await page.screenshot({ path, animations: 'disabled' });
}
await browser.close();
```

Build the Storybook, serve it, run the script, and send the directory:

```bash
npx storybook build --output-dir storybook-static
npx http-server storybook-static --port 6006 --silent &
node capture-stories.mjs
probara snap upload screenshots --build-name storybook --browser chromium --viewport 1280x720
```

A separate build name keeps the stories apart from the screenshots of the end-to-end tests of the
same commit.

## `probara snap finalize`

<!-- help: snap finalize -->

```text
Usage: probara snap finalize [options]

Finalize the Snap build the jobs of a run joined by a nonce.

For the jobs that join one Probara Snap build by the nonce they share, without a total: the machines
of a Cypress run (snap: true in the reporter options of every machine), and any job with
PROBARA_SNAP_NONCE set and no shard. The build is complete once this command says so. Run it in a
final job, after every one of them, even when tests failed.

Without a build name (--build-name or PROBARA_SNAP_BUILD_NAME), every build of the nonce is
finalized, and each one is logged; with one, only that build. The nonce is the one of --nonce,
resolved as the reporter resolves it: without it, the nonce the CI gives. A build that is already
finalized counts as finalized.

Exit 0: every build is finalized. Exit 1: Probara refused one or could not be reached, no job sent a
build with the nonce, or a build got no screenshots yet; the other builds are finalized all the
same. Exit 2: no nonce is known, or the command line is wrong.

A run sharded with --shard (Playwright, Vitest) carries its total and needs no finalize: its last
shard completes the build.

With --skip-if-empty, a nonce no job sent a build with gets a skipped build, which passes: for a
pipeline whose visual jobs do not always run.

Example:
  probara snap finalize
  probara snap finalize --build-name mobile --nonce "$PIPELINE_ID"

Options:
  --project <code>     Project code, such as SHOP
                       env: PROBARA_PROJECT
  --base-url <url>     Probara URL
                       env: PROBARA_BASE_URL
                       default: https://app.probara.net
  --build-name <name>  Only the Snap build of this name, not all of the nonce
                       env: PROBARA_SNAP_BUILD_NAME
                       default: every build of the nonce
  --nonce <nonce>      What the machines of the run share, as they sent it
                       env: PROBARA_SNAP_NONCE
                       default: detected from the CI
  --skip-if-empty      Send a skipped build when no job sent the build of the nonce
  --branch <name>      Branch of the skipped build of --skip-if-empty
                       env: PROBARA_BRANCH
                       default: detected from the CI
  --commit <sha>       Commit of the skipped build of --skip-if-empty, a full SHA
                       env: PROBARA_COMMIT
                       default: detected from the CI
  --timeout <ms>       Timeout of one HTTP attempt, in milliseconds
                       default: 30000
  --max-retries <n>    Retries of a failed request, 0 to 10
                       default: 4
  --json               Print a JSON summary on stdout
  --debug              Log every request
                       env: PROBARA_DEBUG
                       default: false
  -h, --help           Show this help

Environment:
  PROBARA_API_TOKEN  The API token, or an upload key of the project. Without one, a GitHub Actions
                     job signs in itself: with the permission id-token: write, or as the pull
                     request of a fork. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done (the build is finalized, or already was; or no job sent it and --skip-if-empty sent a
     skipped one); or disabled by PROBARA_ENABLED=false.
  1  Probara refused the request (the log says why: 404 when no build has this name and nonce, 409
     when no machine sent its screenshots yet or the build failed or expired, 422 when the build has
     a shard total), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, not configured, no nonce and none the CI gives,
     no full commit or no branch known for --skip-if-empty). Nothing was sent.
```

Use it for the machines of a Cypress run: with `snap: true` (`PROBARA_SNAP=true`) in the reporter
options, every machine joins one Probara Snap build by the nonce they share, without a total, and
Probara waits for this command before it compares the build
([Cypress reporter](https://github.com/cynch-me/probara-sdk/blob/main/packages/cypress-reporter/docs/snap.md#specs-split-across-machines)).
The same goes for every job that sends screenshots with `PROBARA_SNAP_NONCE` set and no shard. Run it
in a final job, after every machine, **even when tests failed**:

```bash
probara snap finalize
```

It finalizes every build of the nonce, whatever its name, and logs each one. With a build name
(`--build-name`, `PROBARA_SNAP_BUILD_NAME`) it finalizes that one alone. The nonce is the one the machines
had: `--nonce`, `PROBARA_SNAP_NONCE`, else what the CI gives, the run id and attempt on GitHub Actions and the
pipeline id elsewhere:

```bash
probara snap finalize --build-name mobile --nonce nightly-7
PROBARA_SNAP_NONCE=nightly-7 probara snap finalize --json
```

- Probara answers 404 when no machine sent a build with this name and nonce, 409 while no machine
  has sent its screenshots (or when the build failed or expired), and 422 for a build split with a
  fixed number of shards, which its last shard completes. Each one exits 1, with what Probara said, and the other builds of the nonce are finalized all the same.
- Without a build name, a list of the builds that Probara refuses or that cannot be read exits 1 too, and finalizes none.
- Finalizing twice is harmless: the build stays as it is, and the exit code is 0.
- A machine that joins after the finalize is refused: run the command once every machine is done.
- With `--skip-if-empty`, a run whose visual jobs did not run gets a skipped build, which passes:

  ```bash
  probara snap finalize --skip-if-empty
  ```

- A run sharded with `--shard` (Playwright, Vitest) carries its total and needs no finalize: its
  last shard completes the build.

## `probara snap wait`

<!-- help: snap wait -->

```text
Usage: probara snap wait [options]

Wait until Probara has compared a Snap build, and exit with its outcome.

For a CI without the GitHub status Probara posts on the commit: run it after the jobs that send the
screenshots. It reads the build every 5 seconds until every screenshot is compared (exit 0), the
build ends with an error or expires, or --max-wait passes (exit 1). With --fail-on-changes, a build
whose changes its review did not accept exits 4: accept them in Probara, then run the job again. A
reference build needs no review and exits 0 unless its review rejected it.

The build is the one of --build; else the newest of --project with the name of --build-name and the
nonce of --nonce (PROBARA_SNAP_NONCE); else, without either, the newest with the nonce the CI gives,
then the newest of the commit of --commit (PROBARA_COMMIT, else the one the CI builds or git has
checked out). A build that no lookup finds exits 1 at once.

Example:
  probara snap wait --fail-on-changes
  probara snap wait --build-name mobile --nonce "$PIPELINE_ID" --max-wait 600

Options:
  --project <code>      Project code, such as SHOP
                        env: PROBARA_PROJECT
  --base-url <url>      Probara URL
                        env: PROBARA_BASE_URL
                        default: https://app.probara.net
  --build-name <name>   Name of the Snap build, as the machines of the run sent it
                        env: PROBARA_SNAP_BUILD_NAME
                        default: default
  --nonce <nonce>       What the machines of the run share, as they sent it
                        env: PROBARA_SNAP_NONCE
                        default: detected from the CI
  --build <ulid>        ULID of the Snap build, instead of its name and nonce or commit
  --max-wait <seconds>  How long to wait for the build to be compared, in seconds
                        default: 900 (15 minutes)
  --fail-on-changes     Exit 4 when the build has changes its review did not accept
  --commit <sha>        Commit the Snap build is of
                        env: PROBARA_COMMIT
                        default: detected from the CI
  --timeout <ms>        Timeout of one HTTP attempt, in milliseconds
                        default: 30000
  --max-retries <n>     Retries of a failed request, 0 to 10
                        default: 4
  --json                Print the build as JSON on stdout, once it is read
  --debug               Log every request
                        env: PROBARA_DEBUG
                        default: false
  -h, --help            Show this help

Environment:
  PROBARA_API_TOKEN  The API token, or an upload key of the project. Without one, a GitHub Actions
                     job signs in itself: with the permission id-token: write, or as the pull
                     request of a fork. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  The build is complete: every screenshot is compared (with --fail-on-changes, and its changes,
     if any, are accepted); or disabled by PROBARA_ENABLED=false.
  1  The build ended with an error or expired, or was still not compared when --max-wait ran out; or
     no build matched, or Probara refused the request or could not be reached after the retries (the
     log says why).
  2  Usage or configuration error (unknown option, invalid value, not configured, a --build that is
     not a ULID, nothing that names the build). Nothing was sent.
  4  The build has changes its review did not accept (not reviewed yet, or rejected; a reference
     build only when rejected), and --fail-on-changes was given.
```

On GitHub, Probara posts the outcome of a build as a status on its commit. In another CI, or to stop
a pipeline before a deploy, run this command in a job after the ones that send the screenshots:

```bash
probara snap wait --fail-on-changes
```

- It finds the build as the jobs named it: the build name and the nonce of a sharded or split run,
  else the commit the CI builds or git has checked out. Give it the values the jobs had
  (`--build-name`, `--nonce`, `--commit`), or the ULID of the build (`--build`, the `build.ulid` of
  `--json`).
- It only lists the builds of the project and reads the one it waits for. An app token needs the
  [**Test reporting** scope](configuration.md#get-a-token), the one that sends the screenshots; the
  log says so when Probara answers `403 forbidden`.
- Without `--fail-on-changes`, a build with changes exits 0: the job only waits for the comparison.
  With it, the job fails (exit 4) until the changes are accepted in Probara: run it again then.
- A build that ended with an error or expired, and a wait longer than `--max-wait` (15 minutes by
  default), exit 1.

```bash
probara snap wait --build-name mobile --nonce nightly-7 --max-wait 600 --json
```

## `probara snap skip`

<!-- help: snap skip -->

```text
Usage: probara snap skip [options]

Send a Snap build without screenshots, which passes at once.

For a change that needs no visual test, such as one that only touches the docs, when the status of
Probara Snap is a required check: the build passes without comparing anything. Give it the
--build-name of the build it stands for.

The build is the one of the commit and the branch the CI builds, or git has checked out (--commit
and --branch win).

Example:
  probara snap skip
  probara snap skip --build-name storybook

Options:
  --project <code>         Project code, such as SHOP
                           env: PROBARA_PROJECT
  --base-url <url>         Probara URL
                           env: PROBARA_BASE_URL
                           default: https://app.probara.net
  --build-name <name>      Name of the Snap build
                           env: PROBARA_SNAP_BUILD_NAME
                           default: default
  --nonce <nonce>          What the machines of the run share, as they sent it
                           env: PROBARA_SNAP_NONCE
                           default: detected from the CI
  --base-branch <name>     Branch the Snap build is compared with
                           env: PROBARA_SNAP_BASE_BRANCH
                           default: the base of the pull request, else the default branch
  --pull-request <number>  Pull or merge request of the Snap build, or false for none
                           env: PROBARA_SNAP_PULL_REQUEST
                           default: detected from the CI
  --mode <mode>            ci compares the build with the git history, monitoring with the latest
                           accepted monitoring build of its name
                           values: ci, monitoring
                           env: PROBARA_SNAP_MODE
                           default: ci
  --branch <name>          Branch the Snap build is of
                           env: PROBARA_BRANCH
                           default: detected from the CI
  --commit <sha>           Commit the Snap build is of, a full SHA
                           env: PROBARA_COMMIT
                           default: detected from the CI
  --timeout <ms>           Timeout of one HTTP attempt, in milliseconds
                           default: 30000
  --max-retries <n>        Retries of a failed request, 0 to 10
                           default: 4
  --json                   Print a JSON summary on stdout
  --debug                  Log every request
                           env: PROBARA_DEBUG
                           default: false
  -h, --help               Show this help

Environment:
  PROBARA_API_TOKEN  The API token, or an upload key of the project. Without one, a GitHub Actions
                     job signs in itself: with the permission id-token: write, or as the pull
                     request of a fork. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: the skipped build passed; or disabled by PROBARA_ENABLED=false.
  1  Probara refused the build (the log says why), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, invalid value, not configured, no full commit or
     no branch known). Nothing was sent.
```

When the status of Probara Snap is a required check, a pull request that runs no visual test never
gets it, and cannot be merged. Send a skipped build instead:

```bash
probara snap skip
probara snap skip --build-name storybook
```

- The build has no screenshots, uses none of the plan, passes at once, and is never a baseline.
- Send one for every build name the pull request misses: a check belongs to a build name.
- The reporters do the same with `snapSkipped: true` (`PROBARA_SNAP_SKIPPED=true`). The
  [CI page](ci/snap.md#skip-the-visual-tests) shows a whole job.

## `probara snap download`

<!-- help: snap download -->

```text
Usage: probara snap download [options]

Write the screenshots of a compared Snap build to a directory.

Writes every screenshot of the build to a file named as it, in folders at each /, with the extension
of its type: cart.png, cart.jpg, cart.aria.yml, cart.json. With --diffs, it writes only what
differs: cart.base.png is the baseline, cart.png the screenshot and cart.diff.png the marked
changes. The directory must be empty or new. Two screenshots of one name, such as two browsers, are
told apart by a number: cart (2).png.

The build is found as probara snap wait finds it: the one of --build; else the newest with the name
of --build-name and the nonce of --nonce or of the CI, then of the commit. With --reference, it is
the build the next one of the name would be compared with instead, to open it on your machine: on
the base branch of the project, or on the branch of --branch. With --mode monitoring, it is a
scheduled build, of any branch without --branch. It must be compared already.

Example:
  probara snap download --build 01J9Z3K4M5N6P7Q8R9S0T1V2W3
  probara snap download --diffs --output snap-diffs
  probara snap download --reference --build-name storybook
  probara snap download --reference --branch 'release/*'

Options:
  --project <code>     Project code, such as SHOP
                       env: PROBARA_PROJECT
  --base-url <url>     Probara URL
                       env: PROBARA_BASE_URL
                       default: https://app.probara.net
  --build-name <name>  Name of the Snap build, as the machines of the run sent it
                       env: PROBARA_SNAP_BUILD_NAME
                       default: default
  --nonce <nonce>      What the machines of the run share, as they sent it
                       env: PROBARA_SNAP_NONCE
                       default: detected from the CI
  --mode <mode>        Mode of the build of --reference
                       values: ci, monitoring
                       env: PROBARA_SNAP_MODE
                       default: ci
  --output <dir>       Directory to write the images to, empty or new
                       default: probara-snap-<number of the build>
  --diffs              Write only what differs: the baseline, the screenshot and the marked changes
                       of each one
  --reference          Take the build the next one of the name would be compared with, on the base
                       branch of the project unless --branch names another
  --build <ulid>       ULID of the Snap build, instead of its name and nonce or commit
  --branch <branch>    Branch of --reference, or a quoted pattern such as 'release/*'; without it,
                       the base branch of the project, or any branch with --mode monitoring
  --commit <sha>       Commit the Snap build is of
                       env: PROBARA_COMMIT
                       default: detected from the CI
  --timeout <ms>       Timeout of one HTTP attempt, in milliseconds
                       default: 30000
  --max-retries <n>    Retries of a failed request, 0 to 10
                       default: 4
  --json               Print a JSON summary on stdout
  --debug              Log every request
                       env: PROBARA_DEBUG
                       default: false
  -h, --help           Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required): an app token with the test-reporting scope, an upload
                     key of the project, or a personal one. There is no flag for it: a command line
                     leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: the screenshots are in the directory; or disabled by PROBARA_ENABLED=false.
  1  No build matched, or it is not compared; or Probara refused a screenshot (403 for a token
     without access to them) or could not be reached after the retries. The screenshots read before
     a failure stay in the directory.
  2  Usage or configuration error (unknown option, not configured, a --build that is not a ULID,
     nothing that names the build, a directory that is not empty). Nothing was written.
```

```bash
probara snap download --output latest-screenshots
probara snap download --diffs --output snap-diffs --json
probara snap download --reference --build-name storybook --output reference
probara snap download --reference --branch 'release/*' --output release
```

- With `--reference`, it takes the build the next one of the name would be compared with, on the
  base branch of the project. `--branch` names another branch, or a pattern such as `'release/*'`: quote it, so that the
  shell does not expand it. `--mode monitoring` takes the scheduled builds, of any branch without `--branch`. When no
  build can be the baseline there, it exits 1 and says which name, branch and mode it asked for. It takes no `--build`,
  `--nonce` or `--commit`.

- It takes the token that uploads: an app token (one of the **Probara CLI** app needs the
  `test-reporting` scope), an upload key of the project, or the personal API token of a person with
  access to it ([API tokens](https://docs.probara.net/en/developers/authentication/)). The sign-in of
  a CI job without a token does not cover it.
- Characters a file name cannot hold (`:`, `?`, `*`...) become `-`, and no name leaves the
  directory.
- With `--diffs`, it says the number and the branch of the build it was compared with. `--json` has it in `build.base`, or
  `null` when there is none.
- Without `--diffs`, the removed screenshots are left out, since the build does not hold them. With
  it, the ones that did not change are.

## Probara Vis

A Vis is a capture of a bug: a video or a screenshot, with the console, network and user actions
of the page when they were recorded. It belongs to the organization, not to a project, and is shown
as `VIS-<n>`. The `vis` commands need a **personal API token** in `PROBARA_API_TOKEN`
([API tokens](https://docs.probara.net/en/developers/authentication/)): an app token cannot use
these commands, and Probara answers `403 forbidden` to it here. They need Probara Vis on the plan
of the organization (Pro and Enterprise); without it every command exits 1 with `403 forbidden`.
Each command takes the ULID of a Vis or its display ID, such as `VIS-12`.

## `probara vis list`

<!-- help: vis list -->

```text
Usage: probara vis list [options]

List the organization's Vises, newest first.

Prints one line per Vis: its display ID, kind, status, creation date and title. Only the Vises you
can see are listed, and only ready ones unless --status says otherwise. The log line after the list
says which page this is and how many Vises match: pass --page for the next one.

Example:
  probara vis list --kind video --search checkout

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --kind <kind>      Only the Vises of this kind
                     values: video, screenshot, replay
  --from <source>    Only the Vises made from this source
                     values: extension, recording_link, sdk, upload, cli
  --creator <ulid>   Only the Vises this member (user ULID) created
  --status <status>  Only the Vises in this status; pending lists only your own
                     values: pending, ready, failed
                     default: ready
  --search <text>    Only the Vises whose title contains this text, ignoring case
  --page <n>         Page to list, from 1
                     default: 1
  --page-size <n>    Vises per page, 1 to 200
                     default: 50
  --folder <ulid>    Only the Vises in this folder (its ULID), or none for the Vises in no folder
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the page of Vises as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a Vis you cannot see), or could
     not be reached after the retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID or a
     VIS-<n> display ID, not configured). Nothing was sent.
```

```bash
probara vis list --kind video --search checkout
```

<!-- output: stdout -->

```text
$ probara vis list
VIS-12  video  ready  2026-09-29  Checkout button does nothing
```

- Without `--status`, only `ready` Vises are listed. `--status pending` lists only your own pending
  Vises: the ones still uploading, or left behind by an upload that failed.
- A Vis in a private folder, or a private Vis you were not granted, is never listed.
- `--json` prints the page as Probara answers it: `items`, `page`, `pageSize` and `total`.

## `probara vis get`

<!-- help: vis get -->

```text
Usage: probara vis get [options] <id>

Show one Vis.

The id is the ULID of the Vis or its display ID, such as VIS-12. A Vis you cannot see is not found
(exit 1).

Example:
  probara vis get VIS-12

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the Vis as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a Vis you cannot see), or could
     not be reached after the retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID or a
     VIS-<n> display ID, not configured). Nothing was sent.
```

```bash
probara vis get VIS-12
probara vis get VIS-12 --json
```

## `probara vis create`

<!-- help: vis create -->

```text
Usage: probara vis create [options] <file>

Upload a recording or a screenshot as a new Vis.

The file is an MP4 or WebM video, or a PNG, JPEG or WebP screenshot, recognized by its content. A
video is uploaded in parts of 8 MiB, each retried on its own after a transient failure, and needs
its length: it is read from the file, and --duration-ms gives it when the file does not record it (a
WebM file written by a browser often does not). On success stdout holds the ULID, the display ID and
the URL of the Vis, separated by spaces.

With --playwright-trace, the trace archive Playwright recorded with the video is read first: its
console messages, network requests (with their headers and bodies when the trace holds them) and the
actions of the test (clicks, fills, key presses, navigations) are uploaded as the diagnostics of the
Vis, timed from the start of the video. Credentials, cookies, tokens and passwords are redacted
before anything leaves the machine, and typed values are masked. A trace that cannot be read sends
nothing.

The Vis is created pending and finalized once every file arrived. When an upload fails, the pending
Vis is deleted again; if Probara cannot be reached for that either, it deletes the Vis seven days
after its creation.

Example:
  probara vis create test-results/checkout/video.webm \
    --playwright-trace test-results/checkout/trace.zip --title "Checkout fails"

Options:
  --base-url <url>                Probara URL
                                  env: PROBARA_BASE_URL
                                  default: https://app.probara.net
  --title <text>                  Title of the Vis, 1 to 200 characters; the file name when omitted
  --description <markdown>        Description of the Vis, in Markdown
  --folder <ulid>                 Folder of the Vis (its ULID)
  --private                       Create the Vis private: only you, the members and groups you
                                  grant, and owners and admins see it
  --page-url <url>                The http or https URL of the page the recording or screenshot
                                  shows
  --metadata <key=value>          Custom metadata of the Vis, such as build=1.42.0; at most 10 KB in
                                  all (repeatable)
  --duration-ms <ms>              Length of the video in milliseconds; required when the file does
                                  not record its length
                                  default: read from the MP4 or WebM file
  --playwright-trace <trace.zip>  Playwright trace of the video: its console messages, network
                                  requests and actions are uploaded as the diagnostics of the Vis,
                                  redacted
  --timeout <ms>                  Timeout of one HTTP attempt, in milliseconds
                                  default: 30000
  --max-retries <n>               Retries of a failed request, 0 to 10
                                  default: 4
  --json                          Print the created Vis, with its url, as JSON on stdout
  --debug                         Log every request
                                  env: PROBARA_DEBUG
                                  default: false
  -h, --help                      Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the Vis or an upload (the log says why), or could not be reached after the
     retries. The pending Vis was deleted again, unless the log says Probara could not be reached
     for that either: Probara then deletes it seven days after its creation.
  2  Usage, configuration or input error (unknown option, invalid value, not configured, a file that
     cannot be read or is not an MP4, WebM, PNG, JPEG or WebP file, a video whose length the file
     does not record and no --duration-ms, a Playwright trace that cannot be read). Nothing was
     sent.
```

Upload a recording, with its length when the file does not record it, or a screenshot of a page:

```bash
probara vis create recording.webm --duration-ms 42000 --title "Checkout fails"
probara vis create screenshot.png --page-url https://shop.example.com/checkout --metadata build=1.42.0
```

<!-- output: stdout -->

```text
$ probara vis create recording.webm --duration-ms 42000 --title "Checkout fails"
01J9Z3K4M5N6P7Q8R9S0T1V2W3 VIS-13 https://app.probara.net/vis/VIS-13
```

- The file is recognized by its first bytes, not its name: an MP4 or WebM video, or a PNG, JPEG
  or WebP image (at most 10 MiB).
- The length of an MP4 is always in the file; a WebM file records it when the tool that wrote it
  could (Playwright and ffmpeg do, a browser's MediaRecorder does not). Without it, pass
  `--duration-ms`. The plan limits the length of a recording: Probara refuses a longer one when the
  Vis is finalized, and the CLI deletes the pending Vis again (exit 1).
- A video goes in parts of 8 MiB. A part that fails with a network error, a timeout, 429 or 5xx is
  sent again on its own, up to `--max-retries` times; the parts already sent stay.
- `--metadata` takes `key=value`, split at the first `=`: `--metadata note=a,b` is the value `a,b`.
- With `PROBARA_ENABLED=false`, the files are still read and checked (exit 2 when one cannot be
  used), and nothing is sent.

### A Playwright video with its trace

Playwright records the video and the trace of a test into its `test-results` folder (`video: 'on'`
and `trace: 'on'`, or `retain-on-failure`, in `playwright.config`). Upload both:

```bash
probara vis create test-results/checkout/video.webm --playwright-trace test-results/checkout/trace.zip --title "Checkout fails"
```

<!-- output: vis -->

```text
$ probara vis create test-results/checkout/video.webm --playwright-trace test-results/checkout/trace.zip --title "Checkout fails"
[probara] Diagnostics from the trace: 4 console messages, 3 requests, 5 actions
[probara] Created VIS-13: uploading test-results/checkout/video.webm (8 KiB)
[probara] Uploaded VIS-13: https://app.probara.net/vis/VIS-13
01J9Z3K4M5N6P7Q8R9S0T1V2W3 VIS-13 https://app.probara.net/vis/VIS-13
```

What the trace becomes, in the [diagnostics formats](https://docs.probara.net/en/developers/api/vis-media/#diagnostics-formats)
of a Vis, gzip-compressed, each line timed from the start of the video:

| Stream    | From the trace                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| `console` | Every console message of the page, with its level and source, and every uncaught page error with its stack         |
| `network` | Every request the browser made: method, URL, status, headers, timing, and the bodies the trace kept (up to 64 KiB) |
| `events`  | The actions of the test: clicks, fills, key presses and navigations, with the selector of the element              |

- Everything goes through the redaction of [`@probara/vis-capture`](https://github.com/cynch-me/probara-sdk/blob/main/packages/vis-capture/README.md)
  before it is sent: the `Authorization`, `Cookie` and `Set-Cookie` headers, tokens, keys,
  passwords and card numbers in URLs, headers and bodies become `PROBARA_REDACTED`.
- A filled value is masked, one `*` per character, and the value of a field whose selector names a
  password, a token, a PIN or a card is not recorded at all.
- A trace that cannot be read (not a ZIP archive, no `trace.trace` in it, a line that is not JSON,
  a file larger than 128 MiB once decompressed)
  exits 2 and sends nothing, the video included: rerun with the right file, or without
  `--playwright-trace`.

## `probara vis update`

<!-- help: vis update -->

```text
Usage: probara vis update [options] <id>

Change the title, description, folder or visibility of a Vis.

The id is the ULID of the Vis or its display ID, such as VIS-12. Only the options given change.
Changing a Vis takes being its creator, or an owner or admin of the organization.

Example:
  probara vis update VIS-12 --title "Checkout fails on Safari" --visibility private

Options:
  --base-url <url>          Probara URL
                            env: PROBARA_BASE_URL
                            default: https://app.probara.net
  --title <text>            Title of the Vis, 1 to 200 characters
  --description <markdown>  Description of the Vis, in Markdown; an empty one clears it
  --folder <ulid>           Move the Vis to this folder (its ULID), or none to take it out of its
                            folder
  --visibility <mode>       public: every member of the organization sees the Vis; private: only
                            you, the members and groups granted it, and owners and admins
                            values: public, private
  --timeout <ms>            Timeout of one HTTP attempt, in milliseconds
                            default: 30000
  --max-retries <n>         Retries of a failed request, 0 to 10
                            default: 4
  --json                    Print the updated Vis as JSON on stdout
  --debug                   Log every request
                            env: PROBARA_DEBUG
                            default: false
  -h, --help                Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a Vis you cannot see), or could
     not be reached after the retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID or a
     VIS-<n> display ID, not configured). Nothing was sent.
```

```bash
probara vis update VIS-12 --title "Checkout fails on Safari" --visibility private
probara vis update VIS-12 --folder none
```

- `--folder none` takes the Vis out of its folder; `--description ""` clears the description.
- Making a Vis private also stops its link sharing: a link shared with anyone stops working.

## `probara vis delete`

<!-- help: vis delete -->

```text
Usage: probara vis delete [options] <id>

Delete a Vis and all its media.

The id is the ULID of the Vis or its display ID, such as VIS-12. The command shows the Vis and asks
for a confirmation on the terminal; --yes deletes without asking, and is required when stdin is not
a terminal (in CI). A deleted Vis cannot be restored.

Example:
  probara vis delete VIS-12 --yes

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --yes              Delete without asking for a confirmation (required when stdin is not a
                     terminal)
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print a JSON summary on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the deletion or could not be reached after the retries, or the deletion was not
     confirmed. Nothing was deleted.
  2  Usage or configuration error (unknown option, an id that is not a ULID or a VIS-<n> display ID,
     not configured, no --yes when stdin is not a terminal). Nothing was deleted.
```

```bash
probara vis delete VIS-12 --yes
```

On a terminal, the command shows the Vis and waits for `y`:

```text
Delete VIS-12 "Checkout button does nothing" and all its media? It cannot be restored. [y/N]
```

Any other answer keeps the Vis (exit 1). In CI, stdin is not a terminal: without `--yes` the
command deletes nothing and exits 2.

## `probara vis record`

<!-- help: vis record -->

```text
Usage: probara vis record [options] --cdp <endpoint>

Record a page of a browser over the Chrome DevTools Protocol as a replay Vis.

Attaches to a Chromium browser that has a debugging port (started with --remote-debugging-port, or
driven by Playwright, Puppeteer or an agent) and records one page: the one --target names, or the
only one. The capture script of @probara/vis-capture is injected into the page and into every
document it navigates to. It records the page as a DOM replay, with the console, the network
requests and the user actions, each timed from the start of the replay. Typed text is masked,
password fields are never recorded, and elements marked data-probara-blur are left out. The browser
receives the capture script and nothing else.

The recording stops on Ctrl+C or SIGTERM, after --duration, when the page closes, or at the longest
recording the plan allows, which the command reads from Probara before the recording starts (60
minutes when Probara does not answer it); a --duration longer than the plan allows stops there too.
Then the Vis is created and uploaded: its length is the time recorded, never more than the limit.
When Probara still refuses a recording as too long, the Vis keeps the recording up to the plan
limit. Credentials, cookies, tokens and passwords are redacted in the page, and again before
anything is sent. When nothing was captured, no Vis is created. On success stdout holds the ULID,
the display ID and the URL of the Vis, separated by spaces.

Example:
  probara vis record --cdp http://127.0.0.1:9222 --duration 60 --title "Checkout fails"

Options:
  --base-url <url>          Probara URL
                            env: PROBARA_BASE_URL
                            default: https://app.probara.net
  --title <text>            Title of the Vis, 1 to 200 characters; the title of the page when
                            omitted
  --description <markdown>  Description of the Vis, in Markdown
  --folder <ulid>           Folder of the Vis (its ULID)
  --private                 Create the Vis private: only you, the members and groups you grant, and
                            owners and admins see it
  --metadata <key=value>    Custom metadata of the Vis, such as build=1.42.0; at most 10 KB in all
                            (repeatable)
  --cdp <endpoint>          The Chrome DevTools Protocol endpoint of the browser: its debugging
                            port, such as http://127.0.0.1:9222, or the WebSocket debugger URL of
                            the browser or of one page
  --target <page>           The page to record: its target id, or part of its URL; required when the
                            browser has several pages
  --duration <seconds>      Stop the recording after this many seconds
                            default: until stopped, at most the plan's longest recording
  --timeout <ms>            Timeout of one HTTP attempt, in milliseconds
                            default: 30000
  --max-retries <n>         Retries of a failed request, 0 to 10
                            default: 4
  --json                    Print the created Vis, with its url, as JSON on stdout
  --debug                   Log every request
                            env: PROBARA_DEBUG
                            default: false
  -h, --help                Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: the recording is a Vis; or disabled by PROBARA_ENABLED=false: nothing was recorded or
     sent.
  1  The browser could not be reached or the recording failed; or nothing was captured, or a signal
     came before the recording started, and no Vis was created; or Probara refused the Vis or an
     upload (the log says why), or could not be reached after the retries. A Vis whose upload failed
     was deleted again, unless the log says Probara could not be reached for that either: Probara
     then deletes it seven days after its creation.
  2  Usage or configuration error (unknown option, invalid value, not configured, no --cdp, a
     browser with several pages and no --target, a --target that matches no page or several).
     Nothing was recorded or sent.
```

Start a Chromium browser with a debugging port, or use the one your agent or test runner drives,
then record the page it works in:

```bash
probara vis record --cdp http://127.0.0.1:9222 --duration 60 --title "Checkout fails"
```

<!-- output: vis -->

```text
$ probara vis record --cdp http://127.0.0.1:9222
[probara] Recording "Checkout" (https://shop.example.com/checkout): stop with Ctrl+C, or close the page
[probara] The page closed: the recording ends
[probara] Recorded 4.0 s: 6 replay events, 1 console message, 1 request, 1 action
[probara] Created VIS-13: uploading the replay (1 KiB)
[probara] Uploaded VIS-13: https://app.probara.net/vis/VIS-13
01J9Z3K4M5N6P7Q8R9S0T1V2W3 VIS-13 https://app.probara.net/vis/VIS-13
```

- `--cdp` takes the debugging port of the browser (Chrome started with
  `--remote-debugging-port=9222`, or Playwright's `chromium.launch({ args: ['--remote-debugging-port=9222'] })`),
  or a WebSocket debugger URL: the browser's, or one page's from `http://127.0.0.1:9222/json/list`.
  Whoever reaches a debugging port controls the browser: keep it on `127.0.0.1`.
- With several pages open, `--target` picks one by its id or by part of its URL; without it the
  command lists the pages and exits 2.
- A replay rebuilds the page from its DOM; it is not a video. The content of a cross-origin
  iframe and what a canvas draws are not recorded.
- The recording follows the page across navigations and stops when the page closes. Ctrl+C
  stops it and uploads what was recorded. A second Ctrl+C (or SIGTERM), while it uploads, cancels
  the requests in flight, retries none of them, removes the temporary files and makes one attempt,
  of about 5 seconds at most, to delete the pending Vis. One line then says whether the Vis was
  deleted, or that its deletion could not be confirmed and Probara deletes it seven days after its
  creation. The command then exits 1. A third Ctrl+C ends it at once.
- Before the recording starts, the CLI reads the plan's longest recording from Probara
  (`GET /api/v1/vis-settings`) and stops when it reaches it, with a log line that names it; on a plan
  without a limit it records until it is stopped. It waits at most 3 seconds for that answer, and
  Ctrl+C while it waits ends the command before anything is recorded or created (exit 1). When the
  limit cannot be read in time, it records at most 60 minutes, the longest any plan allows, and when Probara then refuses the length, its
  answer names the plan's limit, and the Vis keeps the first minutes up to it.
- Everything the page sends is checked before it is kept: a message larger than 32 MiB, or one
  that is not capture data, is dropped and counted in the log. The replay is written to a
  temporary file as it arrives (at most 1 GiB); the console, network and user event streams
  keep their newest entries within the limits of the capture engine.

## Recording links

A recording link is a URL you send to anyone, a customer or a tester, who records their screen with
it in the browser, with no Probara account. What they record arrives as a Vis of the organization,
with the title, folder and reference of the link. The `vis recording-links` commands manage these
links; they need the same personal API token as the other `vis` commands, and a member manages only
the links they created (owners and admins manage every link).

<!-- help: vis recording-links -->

```text
Usage: probara vis recording-links <command> [options]

Commands:
  list                   List the recording links you manage, newest first
  get <id>               Show one recording link and its URL
  create --title <text>  Create a recording link: a URL anyone records their screen with, no account
                         needed
  update <id>            Change the title, folder, reference, expiry or microphone of a recording
                         link
  revoke <id>            Stop a recording link for good
  delete <id>            Delete a recording link; the Vises it received are kept

Run "probara vis recording-links <command> --help" for its options.
```

## `probara vis recording-links list`

<!-- help: vis recording-links list -->

```text
Usage: probara vis recording-links list [options]

List the recording links you manage, newest first.

Prints one line per link: its ULID, state, mode, how many recordings it received and its title. You
manage the links you created; owners and admins manage every link of the organization. The log line
after the list says which page this is and how many links match: pass --page for the next one.

Example:
  probara vis recording-links list --state active

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --page <n>         Page to list, from 1
                     default: 1
  --page-size <n>    Links per page, 1 to 200
                     default: 50
  --state <state>    Only the active links, or only the revoked ones
                     values: active, revoked
                     default: every link
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the page of links as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a link you do not manage, 409
     for a revoked link or past the recording links of the plan), or could not be reached after the
     retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID, no
     --title for create, an --expires in the past, nothing to change, not configured). Nothing was
     sent.
```

```bash
probara vis recording-links list --state active
```

<!-- output: stdout -->

```text
$ probara vis recording-links list
<ULID>  active  reusable  0 received  Support recordings
```

- Without `--state`, active and revoked links are listed together.
- `--json` prints the page as Probara answers it: `items`, `page`, `pageSize` and `total`, each
  link with its `url`.

## `probara vis recording-links get`

<!-- help: vis recording-links get -->

```text
Usage: probara vis recording-links get [options] <id>

Show one recording link and its URL.

The id is the ULID of the link. A link you do not manage is not found (exit 1). A revoked link has
no URL.

Example:
  probara vis recording-links get 01KC0000000000000000000R1K

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the link as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a link you do not manage, 409
     for a revoked link or past the recording links of the plan), or could not be reached after the
     retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID, no
     --title for create, an --expires in the past, nothing to change, not configured). Nothing was
     sent.
```

```bash
probara vis recording-links get 01KC0000000000000000000R1K
```

## `probara vis recording-links create`

<!-- help: vis recording-links create -->

```text
Usage: probara vis recording-links create [options] --title <text>

Create a recording link: a URL anyone records their screen with, no account needed.

What someone records with the link arrives as a Vis of the organization, titled --title, in
--folder, with --reference kept on it. A one-time link stops working after the first recording; any
link stops at --expires, and for good once revoked. On success stdout holds the ULID and the URL of
the link, separated by a space.

Each link created counts against the recording links per month of the plan, deleted ones included:
past them, Probara refuses the link (exit 1).

Example:
  probara vis recording-links create --title "Checkout bug" --reference SUP-1042 \
    --expires 2026-12-31T18:00:00Z

Options:
  --base-url <url>    Probara URL
                      env: PROBARA_BASE_URL
                      default: https://app.probara.net
  --title <text>      The default title of the Vises the link receives, 1 to 200 characters
  --folder <ulid>     The folder the Vises the link receives go into (its ULID), never a private one
  --reference <text>  Text kept on every Vis the link receives, such as a ticket number; at most 200
                      characters
  --one-time          The first recording takes the link: it then stops working
  --expires <time>    When the link stops working: a date and time with its time zone, such as
                      2026-12-31T18:00:00Z, or never; never when omitted
  --[no-]microphone   Start the recorder of the link with the microphone on, or off with
                      --no-microphone; off when omitted
  --timeout <ms>      Timeout of one HTTP attempt, in milliseconds
                      default: 30000
  --max-retries <n>   Retries of a failed request, 0 to 10
                      default: 4
  --json              Print the created link as JSON on stdout
  --debug             Log every request
                      env: PROBARA_DEBUG
                      default: false
  -h, --help          Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a link you do not manage, 409
     for a revoked link or past the recording links of the plan), or could not be reached after the
     retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID, no
     --title for create, an --expires in the past, nothing to change, not configured). Nothing was
     sent.
```

```bash
probara vis recording-links create --title "Checkout bug" --reference SUP-1042 \
  --expires 2026-12-31T18:00:00Z
probara vis recording-links create --title "Beta feedback" --one-time --microphone
```

- Send the URL the command prints: whoever opens it records with no account. Treat it like a
  password: anyone who has it can send recordings into the organization until it expires or you
  revoke it.
- `--expires` takes a date and time with its time zone, such as `2026-12-31T18:00:00Z` or
  `2026-12-31T18:00:00-05:00`; a time in the past is refused (exit 2).

## `probara vis recording-links update`

<!-- help: vis recording-links update -->

```text
Usage: probara vis recording-links update [options] <id>

Change the title, folder, reference, expiry or microphone of a recording link.

The id is the ULID of the link. Only the options given change; the mode of a link never does. A
revoked link cannot change (exit 1).

Example:
  probara vis recording-links update 01KC0000000000000000000R1K --expires never

Options:
  --base-url <url>    Probara URL
                      env: PROBARA_BASE_URL
                      default: https://app.probara.net
  --title <text>      The default title of the Vises the link receives, 1 to 200 characters
  --folder <ulid>     Send the Vises the link receives to this folder (its ULID, never a private
                      one), or none for no folder
  --reference <text>  Text kept on every Vis the link receives, such as a ticket number; at most 200
                      characters; an empty one clears it
  --expires <time>    When the link stops working: a date and time with its time zone, such as
                      2026-12-31T18:00:00Z, or never
  --[no-]microphone   Start the recorder of the link with the microphone on, or off with
                      --no-microphone
  --timeout <ms>      Timeout of one HTTP attempt, in milliseconds
                      default: 30000
  --max-retries <n>   Retries of a failed request, 0 to 10
                      default: 4
  --json              Print the updated link as JSON on stdout
  --debug             Log every request
                      env: PROBARA_DEBUG
                      default: false
  -h, --help          Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for a link you do not manage, 409
     for a revoked link or past the recording links of the plan), or could not be reached after the
     retries.
  2  Usage or configuration error (unknown option, invalid value, an id that is not a ULID, no
     --title for create, an --expires in the past, nothing to change, not configured). Nothing was
     sent.
```

```bash
probara vis recording-links update 01KC0000000000000000000R1K --title "Checkout bug, iOS"
probara vis recording-links update 01KC0000000000000000000R1K --folder none --reference "" --expires never
```

- `--folder none` sends the next Vises to no folder, `--reference ""` clears the reference and
  `--expires never` makes the link last until it is revoked. The Vises it already received keep
  their folder and reference.

## `probara vis recording-links revoke`

<!-- help: vis recording-links revoke -->

```text
Usage: probara vis recording-links revoke [options] <id>

Stop a recording link for good.

The id is the ULID of the link. Its URL stops working at once and never works again; the Vises it
received are kept. The command shows the link and asks for a confirmation on the terminal; --yes
revokes without asking, and is required when stdin is not a terminal (in CI).

Example:
  probara vis recording-links revoke 01KC0000000000000000000R1K --yes

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --yes              Revoke without asking for a confirmation (required when stdin is not a
                     terminal)
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the revoked link as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request or could not be reached after the retries, or it was not confirmed.
     The link was left as it was.
  2  Usage or configuration error (unknown option, an id that is not a ULID, not configured, no
     --yes when stdin is not a terminal). The link was left as it was.
```

```bash
probara vis recording-links revoke 01KC0000000000000000000R1K --yes
```

On a terminal, the command shows the link and waits for `y`:

```text
Revoke the recording link "Support recordings"? Its URL stops working for good. [y/N]
```

Any other answer keeps the link working (exit 1). In CI, stdin is not a terminal: without `--yes`
the command revokes nothing and exits 2. A revoked link stays in the list, with what it received.

## `probara vis recording-links delete`

<!-- help: vis recording-links delete -->

```text
Usage: probara vis recording-links delete [options] <id>

Delete a recording link; the Vises it received are kept.

The id is the ULID of the link. Its URL stops working, and the link is gone from the list. The
command shows the link and asks for a confirmation on the terminal; --yes deletes without asking,
and is required when stdin is not a terminal (in CI).

Example:
  probara vis recording-links delete 01KC0000000000000000000R1K --yes

Options:
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --yes              Delete without asking for a confirmation (required when stdin is not a
                     terminal)
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print a JSON summary on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  A personal API token (required): app tokens (probara_app_...) cannot use these
                     commands. There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request or could not be reached after the retries, or it was not confirmed.
     The link was left as it was.
  2  Usage or configuration error (unknown option, an id that is not a ULID, not configured, no
     --yes when stdin is not a terminal). The link was left as it was.
```

```bash
probara vis recording-links delete 01KC0000000000000000000R1K --yes
```

Deleting a link keeps the Vises it received. It still counts against the recording links per month
of the plan.

## Source maps

The Probara error monitoring SDKs send the frames of an error as the browser or Node saw them: in
the built, minified files. With their source maps in Probara, an issue shows each frame in the
original source. The two commands link a built file to its map by a debug ID, so no URL has to
match: inject the debug IDs after the build, deploy the injected files, and upload the maps for the
release the SDK sends (its `release` option).

```bash
probara sourcemaps inject dist
probara sourcemaps upload dist --release shop@1.4.2 --url-prefix "~/assets" --dry-run
```

The dry run lists each map it would send, with its debug ID and URL; without `--dry-run`, the
upload needs `PROBARA_API_TOKEN` and the project (`--project` or `PROBARA_PROJECT`). Use an app
token with the **Error monitoring** scope, created from the **Probara CLI** card in
**Integrations** ([get a token](configuration.md#get-a-token)); the same token records
[release commits](#release-commits) and [release deploys](#release-deploys). A personal API token
works too when its user may write error releases (owners, admins and members).

### Bundler plugins

With Vite, webpack, esbuild or Rollup, a plugin runs both steps at the end of every build, with the
same debug IDs and the same variables, plus `PROBARA_RELEASE` for the release:
[`@probara/vite-plugin`](https://github.com/cynch-me/probara-sdk/blob/main/packages/vite-plugin/README.md),
[`@probara/webpack-plugin`](https://github.com/cynch-me/probara-sdk/blob/main/packages/webpack-plugin/README.md),
[`@probara/esbuild-plugin`](https://github.com/cynch-me/probara-sdk/blob/main/packages/esbuild-plugin/README.md)
and
[`@probara/rollup-plugin`](https://github.com/cynch-me/probara-sdk/blob/main/packages/rollup-plugin/README.md).

### Angular CLI

`ng build` takes no plugin, so the two commands run after it, on its output folder
(`dist/<project>/browser` with the application builder). Build with hidden source maps, so the
deployed files do not name their maps, in the production configuration of `angular.json`:

```json
{
  "projects": {
    "shop": {
      "architect": {
        "build": {
          "configurations": {
            "production": {
              "sourceMap": { "scripts": true, "styles": false, "vendor": false, "hidden": true }
            }
          }
        }
      }
    }
  }
}
```

Then inject, upload and delete the maps before the deploy, for instance as a script of
`package.json`:

```json
{
  "scripts": {
    "build:release": "ng build && probara sourcemaps inject dist/shop/browser && probara sourcemaps upload dist/shop/browser --release shop@$npm_package_version && find dist/shop/browser -name '*.map' -delete"
  }
}
```

The release must be the one `@probara/angular` sends: pass the same `shop@<version>` as its
`release` option. Inject before anything else rewrites the files, and deploy the injected files.
`ng build` already writes a debug ID into each file and its map: inject keeps it and adds the
snippet that hands it to `@probara/angular`, so it reports every file as injected.

## `probara sourcemaps inject`

<!-- help: sourcemaps inject -->

```text
Usage: probara sourcemaps inject [options] <dirs...>

Give the built JavaScript files and their source maps a debug ID.

Run it on the build output, after the build and before the files are deployed and uploaded. Every
.js, .mjs and .cjs file under each directory whose source map is the one its sourceMappingURL
comment names, or <file>.map beside it, gets a debug ID: the one its bundler already wrote, as ng
build does, or else one derived from its contents. It gets a snippet that hands the debug ID to the
Probara error monitoring SDK at runtime, the //# debugId= comment, and "debug_id" in the map, whose
mappings shift with the snippet. Files without a map are left alone.

Running it again changes nothing: a file that already has the snippet is skipped, and the same file
always gets the same debug ID. Deploy the injected files: the snippet is what links an error to its
map.

Example:
  probara sourcemaps inject dist

Options:
  --dry-run   Print what would be injected, and write nothing
  --json      Print each file, its map, its debug ID and its outcome as JSON on stdout
  -h, --help  Show this help

Exit codes:
  0  Done: every file with a map has a debug ID (or already had one); or a dry run, which writes
     nothing.
  1  A map is not a source map (not JSON, or an index map with sections): its file was left as it
     was, and the others were injected.
  2  Usage or input error (unknown option, no directory, a directory that is not one or holds no
     JavaScript file with a source map). Nothing was written.
```

- The snippet goes on the first line of code, after a hashbang, comments and the `"use strict"`
  directive, so the line numbers of the file do not change: only the columns of that line move, and
  the map moves with them.
- Inject before anything else rewrites the files (a CDN that minifies them again breaks the map),
  and deploy the injected files: a file deployed without its snippet has no debug ID at runtime.

## `probara sourcemaps upload`

<!-- help: sourcemaps upload -->

```text
Usage: probara sourcemaps upload [options] <dirs...>

Upload the source maps with a debug ID for a release.

Sends the map of every built file that probara sourcemaps inject gave a debug ID to the error
monitoring of the project, for --release, gzipped, four at a time, with the URL the file is served
at: --url-prefix, then its path from the directory. Probara then shows the frames of the errors in
those files as the original source.

A map without a debug ID is left out with a warning; a map Probara refuses fails the command, and
the others are still sent.

With --bundle, every built file and its map go in one artifact bundle instead: a zip with a manifest
naming each file with its URL, sent for --release and --dist. A map needs no debug ID there: Probara
matches the frames of its file by release, dist and URL. Over 1000 files or 64 MB, the files go in
several bundles.

Example:
  probara sourcemaps upload dist --project SHOP --release shop@1.4.2 --url-prefix "~/assets"
  probara sourcemaps upload dist --project SHOP --release shop@1.4.2 --dist web --bundle

Options:
  --project <code>       Code of the project the source maps belong to
                         env: PROBARA_PROJECT
  --base-url <url>       Probara URL
                         env: PROBARA_BASE_URL
                         default: https://app.probara.net
  --dry-run              Print the debug ID, URL and file of each map that would be uploaded, and
                         send nothing (no token needed)
  --release <release>    Release the source maps belong to, as the error monitoring SDK sends it
                         (its release option); required
  --url-prefix <prefix>  What comes before the path of each file from its directory in the URL it is
                         served at; ~/ stands for any scheme and host, such as "~/assets" (quoted,
                         or the shell expands ~)
                         default: ~/
  --bundle               Send the built files and their maps as one artifact bundle (a zip with a
                         manifest) instead of map by map; maps without a debug ID are matched by
                         --release, --dist and their URL
  --dist <dist>          The dist of the release, as the error monitoring SDK sends it (its dist
                         option); with --bundle only
  --timeout <ms>         Timeout of one HTTP attempt, in milliseconds
                         default: 30000
  --max-retries <n>      Retries of a failed request, 0 to 10
                         default: 4
  --json                 Print the uploaded and failed maps as JSON on stdout
  --debug                Log every request
                         env: PROBARA_DEBUG
                         default: false
  -h, --help             Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: every map with a debug ID was uploaded; or a dry run; or disabled by
     PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused a map (the log says why) or could not be reached after the retries, or a map is
     not a source map. The other maps were uploaded: running the command again uploads every map
     again.
  2  Usage or configuration error (unknown option, no --release, not configured, no directory, a
     directory that holds no source map with a debug ID). Nothing was sent.
```

- The release must be the one the SDK sends, such as `shop@1.4.2`: a map is kept per release.
- The URL is `--url-prefix`, then the path of the file from the directory: `dist/chunks/cart.js`
  with `--url-prefix "~/assets"` is `~/assets/chunks/cart.js`, which stands for
  `https://<any host>/assets/chunks/cart.js`.
- A map over 25 MB is not sent: the command fails for it and sends the others.
- `--bundle` suits builds whose files have no debug ID, and the SDKs' `dist` option: give the
  same `--release` and `--dist` the SDK sends. The dry run prints `-` for a map without a debug
  ID.

## Release lifecycle

A release exists once its first event arrives, or earlier with `probara releases new` in the job that builds it. `probara releases finalize` marks it released once it is deployed, and `probara releases archive` hides an old release from the release list until `probara releases restore` brings it back:

```bash
probara releases new shop@1.4.2 --ref "$GITHUB_SHA" --dry-run
probara releases finalize shop@1.4.2 --dry-run
```

The dry run prints the body it would send. The token needs the **Error monitoring** scope, as for
[source maps](#source-maps).

## `probara releases new`

<!-- help: releases new -->

```text
Usage: probara releases new <version> [options]

Create a release before its events arrive.

The version is the release as the error monitoring SDK sends it (its release option): at most 200
characters, without a newline, tab, slash, backslash or parenthesis, and not ".", ".." or "latest".
Run it in the job that builds the release, before it is deployed.

For a release that already exists, the command logs that it exists and then applies the --ref, --url
and release time you passed. --finalize, or --released with a time, creates it already released.

Example:
  probara releases new shop@1.4.2
  probara releases new shop@1.4.2 --ref "$GITHUB_SHA" --url "$CHANGELOG_URL"

Options:
  --project <code>   Code of the project the release belongs to
                     env: PROBARA_PROJECT
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --dry-run          Print the JSON body that would be sent, and send nothing (no token needed)
  --url <url>        Link of the release, such as its changelog, an http or https URL
  --ref <ref>        VCS reference of the release, such as its commit SHA or tag, at most 200
                     characters
  --finalize         Create the release already released, now
  --released <time>  Create the release already released at this time: an ISO 8601 time with its
                     offset, or unix seconds
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the release, with the issues its commits resolved, as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: Probara created or changed the release, or the release already existed for releases new;
     or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for an unknown release or 422 for an
     invalid version), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, no version, a --released that is not a time, not
     configured). Nothing was sent.
```

## `probara releases finalize`

<!-- help: releases finalize -->

```text
Usage: probara releases finalize <version> [options]

Mark a release as released.

Sets the time the release went live: now, or --released. Run it once the release is deployed.

Example:
  probara releases finalize shop@1.4.2
  probara releases finalize shop@1.4.2 --released 2026-11-28T10:00:00Z

Options:
  --project <code>   Code of the project the release belongs to
                     env: PROBARA_PROJECT
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --dry-run          Print the JSON body that would be sent, and send nothing (no token needed)
  --released <time>  When the release went live: an ISO 8601 time with its offset, such as
                     2026-11-28T10:00:00Z, or unix seconds; now unless given
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the release as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: Probara created or changed the release, or the release already existed for releases new;
     or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for an unknown release or 422 for an
     invalid version), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, no version, a --released that is not a time, not
     configured). Nothing was sent.
```

## `probara releases archive`

<!-- help: releases archive -->

```text
Usage: probara releases archive <version> [options]

Hide a release from the release list.

An archived release still receives events; it is only left out of the release list until it is
restored.

Example:
  probara releases archive shop@1.4.2

Options:
  --project <code>   Code of the project the release belongs to
                     env: PROBARA_PROJECT
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --dry-run          Print the JSON body that would be sent, and send nothing (no token needed)
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the release as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: Probara created or changed the release, or the release already existed for releases new;
     or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for an unknown release or 422 for an
     invalid version), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, no version, a --released that is not a time, not
     configured). Nothing was sent.
```

## `probara releases restore`

<!-- help: releases restore -->

```text
Usage: probara releases restore <version> [options]

Bring an archived release back to the release list.

The release shows in the release list again.

Example:
  probara releases restore shop@1.4.2

Options:
  --project <code>   Code of the project the release belongs to
                     env: PROBARA_PROJECT
  --base-url <url>   Probara URL
                     env: PROBARA_BASE_URL
                     default: https://app.probara.net
  --dry-run          Print the JSON body that would be sent, and send nothing (no token needed)
  --timeout <ms>     Timeout of one HTTP attempt, in milliseconds
                     default: 30000
  --max-retries <n>  Retries of a failed request, 0 to 10
                     default: 4
  --json             Print the release as JSON on stdout
  --debug            Log every request
                     env: PROBARA_DEBUG
                     default: false
  -h, --help         Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: Probara created or changed the release, or the release already existed for releases new;
     or a dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the request (the log says why, such as 404 for an unknown release or 422 for an
     invalid version), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, no version, a --released that is not a time, not
     configured). Nothing was sent.
```

## Release commits

With the commits of each release, an issue of the error monitoring shows the commits that may have
caused it, and a commit whose message says `fixes ERR-12` resolves ERR-12 in that release. Run
`probara releases set-commits` in the job that deploys, with the release the SDK sends:

```bash
probara releases set-commits --release shop@1.4.2 --commit acme/shop@4f2a9c1 --dry-run
```

The dry run prints the body it would send. In a checkout of the repository, `--auto` reads the
repository from the origin remote and the commit from `HEAD` instead. The repository must be linked
to the project through the Probara GitHub App: Probara fetches the commits since the previous release
from GitHub. Without the app, `--local` sends the commits of the local git log itself; the CI
checkout must then hold them (`fetch-depth: 0` in GitHub Actions). The token needs the
**Error monitoring** scope, as for [source maps](#source-maps).

## `probara releases set-commits`

<!-- help: releases set-commits -->

```text
Usage: probara releases set-commits [options]

Tell Probara which commits a release contains.

With the commits of a release, an issue of the error monitoring shows its suspect commits, and a
commit whose message says fixes ERR-<n> resolves that issue in the release. Give exactly one of
--auto, --commit and --local; each repository is a GitHub repository linked to the project, named
owner/name.

--auto sends the HEAD commit of the local repository, in the GitHub repository of its origin remote
(an https or ssh URL), and --commit names repositories and commits itself: Probara fetches the
commits through its GitHub App, from the head of the previous release of that repository, or from
the commit before .. in --commit. --local sends the commits of the local git log instead, with their
authors, times and changed files: those after --previous-commit, else the last --initial-depth.

Example:
  probara releases set-commits --release shop@1.4.2 --auto
  probara releases set-commits --release shop@1.4.2 --commit acme/shop@4f2a9c1

Options:
  --project <code>           Code of the project the release belongs to
                             env: PROBARA_PROJECT
  --base-url <url>           Probara URL
                             env: PROBARA_BASE_URL
                             default: https://app.probara.net
  --dry-run                  Print the JSON body that would be sent, and send nothing (no token
                             needed)
  --release <release>        Release the commits belong to, as the error monitoring SDK sends it
                             (its release option); required
  --auto                     Set the HEAD commit of the local repository as the head of the release,
                             in the GitHub repository of its origin remote: Probara fetches the
                             commits since the previous release
  --commit <owner/name@sha>  A GitHub repository and the commit the release ends at, such as
                             acme/shop@4f2a9c1, or acme/shop@<previous>..<sha> with the commit it
                             starts after; Probara fetches the commits; at most 10 (repeatable)
  --local                    Send the commits of the local git log, with their authors, times and
                             files, in the GitHub repository of the origin remote
  --previous-commit <sha>    With --local: send the commits after this one, at most 100
  --initial-depth <n>        With --local and no --previous-commit: send the last n commits, 1 to
                             100
                             default: 20
  --timeout <ms>             Timeout of one HTTP attempt, in milliseconds
                             default: 30000
  --max-retries <n>          Retries of a failed request, 0 to 10
                             default: 4
  --json                     Print the recorded commits and the resolved issues as JSON on stdout
  --debug                    Log every request
                             env: PROBARA_DEBUG
                             default: false
  -h, --help                 Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: Probara recorded the commits of the release; or no commit follows --previous-commit; or a
     dry run; or disabled by PROBARA_ENABLED=false: nothing was sent.
  1  Probara refused the commits (the log says why, such as 422 for a repository that is not linked
     to the project or a commit GitHub does not have, 409 for a GitHub connection to reconnect), or
     could not be reached after the retries.
  2  Usage or configuration error (unknown option, no --release, not exactly one of --auto, --commit
     and --local, a --commit that does not parse, not a git repository, an origin remote that is not
     on GitHub, not configured). Nothing was sent.
```

- Each repository is a GitHub repository linked to the project, named `owner/name`: an origin such
  as `git@github.com:acme/shop.git` or `https://github.com/acme/shop.git` is `acme/shop`.
- Without a commit before `..`, Probara starts after the head of the previous release of that
  repository.
- `--local` sends at most 100 commits: the newest, when more follow `--previous-commit`.

## Release deploys

A deploy says that a release now runs in an environment. It resolves the issues marked "Resolve on
the next deploy" that were seen in that environment, and the log names them. Run
`probara releases deploys <version> new` in the job that deploys, once the deploy is done, with the
release and the environment the SDK sends:

```bash
probara releases deploys shop@1.4.2 new -e production --started 2026-11-28T10:00:00Z --dry-run
```

The dry run prints the body it would send. `--started` and `--finished` take an ISO 8601 time with
its offset or unix seconds, such as `--finished "$(date +%s)"`. The token needs the **Error monitoring**
scope: an app token from the **Probara CLI** card with that scope works.

## `probara releases deploys new`

<!-- help: releases deploys new -->

```text
Usage: probara releases deploys <version> new [options]

Record a deploy of a release to an environment.

The version is the release as the error monitoring SDK sends it (its release option), and
--environment the environment it was deployed to. Run it in the job that deploys, once the deploy is
done.

A deploy resolves the issues marked "Resolve on the next deploy" that were seen in its environment;
the log names them. --started and --finished take an ISO 8601 time with its offset, such as
2026-11-28T10:00:00Z, or unix seconds.

Example:
  probara releases deploys shop@1.4.2 new -e production
  probara releases deploys shop@1.4.2 new -e staging --url "$CI_JOB_URL"

Options:
  --project <code>          Code of the project the release belongs to
                            env: PROBARA_PROJECT
  --base-url <url>          Probara URL
                            env: PROBARA_BASE_URL
                            default: https://app.probara.net
  --dry-run                 Print the JSON body that would be sent, and send nothing (no token
                            needed)
  -e, --environment <name>  Environment the release was deployed to, as the error monitoring SDK
                            sends it (its environment option), 1 to 64 characters; required
  --name <name>             Name of the deploy, such as the name of the CI job, at most 200
                            characters
  --url <url>               Link of the deploy, such as its CI job, an http or https URL
  --started <time>          When the deploy started: an ISO 8601 time with its offset, such as
                            2026-11-28T10:00:00Z, or unix seconds
  --finished <time>         When the deploy finished, not before --started: an ISO 8601 time with
                            its offset, or unix seconds
  --timeout <ms>            Timeout of one HTTP attempt, in milliseconds
                            default: 30000
  --max-retries <n>         Retries of a failed request, 0 to 10
                            default: 4
  --json                    Print the recorded deploy and the resolved issues as JSON on stdout
  --debug                   Log every request
                            env: PROBARA_DEBUG
                            default: false
  -h, --help                Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  Done: Probara recorded the deploy; or a dry run; or disabled by PROBARA_ENABLED=false: nothing
     was sent.
  1  Probara refused the deploy (the log says why, such as 404 for an unknown project or 422 for an
     invalid value), or could not be reached after the retries.
  2  Usage or configuration error (unknown option, no version, no --environment, a --started or
     --finished that is not a time, --started after --finished, not configured). Nothing was sent.
```

## Release gates

A gate checks a release against the thresholds the project sets in its error monitoring settings:
crash-free users and sessions, new issues, unresolved high-priority issues and the pass rate of the
test runs linked to the release. Run `probara releases gate <version>` in the job that promotes a
release, such as `probara releases gate shop@1.4.2 -e production`, before the deploy step: it prints
each criterion with its status and reason, and exits 1 when one fails, which stops the job. A
criterion without a threshold (`not_configured`) or without enough data (`not_enough_data`) never
fails the gate. Probara refusing the evaluation, or not being reached, exits 2. It needs a personal
API token: an app token cannot read the gate.

## `probara releases gate`

<!-- help: releases gate -->

```text
Usage: probara releases gate <version> [options]

Check a release against the gate of its project.

The gate is set in the error monitoring settings of the project: thresholds on crash-free users and
sessions, new issues, unresolved high-priority issues and the pass rate of the test runs linked to
the release. Each criterion is printed with its status (pass, fail, not_enough_data or
not_configured) and the reason.

It exits 1 when a criterion fails, so a deploy job can stop there; a criterion without enough data
or without a threshold never fails. Probara refusing the evaluation, or not being reached, exits 2.

Example:
  probara releases gate shop@1.4.2
  probara releases gate shop@1.4.2 -e production --period 24h

Options:
  --project <code>          Code of the project the release belongs to
                            env: PROBARA_PROJECT
  --base-url <url>          Probara URL
                            env: PROBARA_BASE_URL
                            default: https://app.probara.net
  -e, --environment <name>  Evaluate the crash-free rates of the release in this environment only,
                            as the error monitoring SDK sends it; every environment without it
  --period <period>         Period the crash-free rates of the release are evaluated over: 24h, 7d,
                            14d, 30d or 90d
                            default: 14d
  --timeout <ms>            Timeout of one HTTP attempt, in milliseconds
                            default: 30000
  --max-retries <n>         Retries of a failed request, 0 to 10
                            default: 4
  --json                    Print the evaluation of the gate, each criterion with its reason, as
                            JSON on stdout
  --debug                   Log every request
                            env: PROBARA_DEBUG
                            default: false
  -h, --help                Show this help

Environment:
  PROBARA_API_TOKEN  The API token (required). There is no flag for it: a command line leaks.
  PROBARA_ENABLED    false turns reporting off: nothing is sent, and the exit code is 0 unless the
                     command line is wrong (exit 2).

Exit codes:
  0  The release passes its gate: no criterion failed (a criterion without enough data or without a
     threshold never fails); or disabled by PROBARA_ENABLED=false: nothing was evaluated.
  1  The release fails its gate: at least one criterion failed; the output says which and why.
  2  Usage, configuration or network error (unknown option, no version, an unknown --period, not
     configured), or Probara refused the evaluation (such as 404 for an unknown release) or could
     not be reached after the retries. No gate was evaluated.
```

## Cron monitoring

`probara monitors run` wraps the command of a cron job so its monitor knows when the job ran,
how long it took and whether it failed. Put it in front of the command in the crontab, with the DSN
of the project, the same one the error monitoring SDKs use:

```crontab
PROBARA_DSN=https://<key>@app.probara.net/1
0 3 * * * probara monitors run nightly-backup -s "0 3 * * *" --timezone Europe/Madrid -- /usr/local/bin/backup.sh
```

With `--schedule` (or `--interval`), the first check-in creates the monitor and every check-in
updates it; without it, create the monitor in Probara first. The command gets the slug in
`PROBARA_MONITOR_SLUG`, and `probara` exits with the command's exit code.

<!-- help: monitors -->

```text
Usage: probara monitors <command> [options]

Commands:
  run <slug> -- <command...>  Run a cron job with check-ins to its monitor

Run "probara monitors <command> --help" for its options.
```

## `probara monitors run`

<!-- help: monitors run -->

```text
Usage: probara monitors run <slug> [options] -- <command...>

Run a cron job with check-ins to its monitor.

Sends an in_progress check-in to the monitor <slug>, runs the command after -- with the same stdin,
stdout and stderr and PROBARA_MONITOR_SLUG set, then sends ok when it exits 0 or error otherwise,
with its duration. probara exits with the exit code of the command, or 128 plus the number of the
signal that ended it; SIGINT and SIGTERM are passed on to it.

With --schedule or --interval, each check-in creates or updates the monitor with that schedule and
the other monitor options; without them, the monitor must exist. Check-ins that cannot be sent are
logged and never stop the command.

Example:
  probara monitors run nightly-backup -s "0 3 * * *" --timezone Europe/Madrid -- ./backup.sh
  probara monitors run cleanup --interval "6 hour" -e staging -- node cleanup.js

Options:
  -e, --environment <name>       Environment of the check-ins, as the error monitoring SDKs send it;
                                 production unless given
  --dsn <dsn>                    DSN of the project the check-ins go to, as the error monitoring
                                 SDKs take it (https://<key>@app.probara.net/1); required
                                 env: PROBARA_DSN
  -s, --schedule <crontab>       Crontab of the monitor, such as "0 3 * * *": each check-in creates
                                 or updates the monitor with it
  --interval <interval>          Interval of the monitor instead of a crontab: a count and a unit
                                 (year, month, week, day, hour, minute), such as "6 hour"
  --check-in-margin <minutes>    Minutes after the expected time before a missing check-in counts as
                                 missed; needs --schedule or --interval
  --max-runtime <minutes>        Minutes the command may run before its check-in times out; needs
                                 --schedule or --interval
  --timezone <zone>              IANA time zone the crontab is read in, such as Europe/Madrid; needs
                                 --schedule or --interval
  --failure-issue-threshold <n>  Failed check-ins in a row before an issue opens; needs --schedule
                                 or --interval
  --recovery-threshold <n>       Successful check-ins in a row before the issue resolves; needs
                                 --schedule or --interval
  -h, --help                     Show this help

Environment:
  PROBARA_ENABLED  false runs the command without check-ins; the exit code is still the command's.

Exit codes:
  0    The command exited 0; or disabled by PROBARA_ENABLED=false and the command exited 0.
       Check-ins that could not be sent never change the exit code.
  2    Usage or configuration error (no slug, no command after --, no or an invalid DSN, a monitor
       option without --schedule or --interval, an invalid --interval): the command was not run. A
       command that exits 2 exits 2 too.
  127  The command could not be started (not found or not executable).
```

## See also

- [Gherkin](gherkin.md): syncing `.feature` files, and importing Cucumber JSON results.
- [Configuration](configuration.md): every option, its variable and its default.
- [Sharded runs](ci/sharding.md): `run create`, the shards, then `run close`.
- [Exit codes](exit-codes.md).
- [Vises API](https://docs.probara.net/en/developers/api/vises/): what the `vis` commands call.
