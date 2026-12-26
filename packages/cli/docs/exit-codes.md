# Exit codes

The exit code says whether the **reporting** worked, not whether the tests passed. A test job keeps
its own status; the import step only fails when Probara did not get the results. `probara run` is the
exception: it exits with the code of the command it runs ([below](#probara-run)).

| Code | Meaning                                                                                                                                              | Retrying helps?     | Commands                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------- |
| 0    | Done: reported, created or closed. Also a dry run without `--fail-on-failed-tests`, and `PROBARA_ENABLED=false`.                                     | —                   | all                                                                  |
| 1    | Reporting to Probara failed at runtime                                                                                                               | Often: read the log | all                                                                  |
| 2    | Usage, configuration or input error. Nothing was sent.                                                                                               | No: fix the command | all                                                                  |
| 3    | A test that is not [quarantined](quarantine.md) failed or was blocked, or something failed outside the tests, and `--fail-on-failed-tests` was given | —                   | `import junit`, `import cucumber`, `import bazel`, `import xcresult` |
| 4    | The Snap build has changes its review did not accept (a reference build only when rejected), and `--fail-on-changes` was given                       | No: review them     | `snap wait`                                                          |

When several apply, 1 and 2 win over 3: a report that failed exits 1 even if tests failed or an
error was left out.

## `probara run`

| Code                | Meaning                                                                  |
| ------------------- | ------------------------------------------------------------------------ |
| 0                   | The command exited 0, or only [quarantined](quarantine.md) tests failed  |
| The command's       | Anything else, whether or not Probara could be reached: the log says why |
| 128 plus the signal | A signal ended the command                                               |
| 127                 | The command could not be started                                         |
| 2                   | The command line of `probara run` is wrong, and the command was not run  |

## What makes each code

**0**

- Every result was recorded (unmatched results included: they are warnings,
  [linking](linking.md#unmatched-results)).
- Some attachments were skipped (missing, too large): warnings too.
- The files hold no testcase: a warning, and nothing to send.
- A dry run that parsed every file, and whose results core could all convert. With
  `--fail-on-failed-tests`, only when the real import would exit 0 too.
- `PROBARA_ENABLED=false`: nothing is sent. The options and files are still checked: an input
  error still exits 2.
- With `--fail-on-failed-tests`: no test failed, or only quarantined ones did ([quarantine](quarantine.md)).
- `--allow-empty` when no report file matched.
- `validate junit` and `validate bazel`: every file can be imported, with or without warnings.
- `import results` when no file matched: nothing was left unsent.
- `run close` on a run that is already closed or aborted.
- `snap finalize`: every build of the nonce, or the one of `--build-name`, is finalized, or already was; or `--skip-if-empty` sent a skipped one.
- `snap upload`: every screenshot is in the build; or the upload failed and
  `--ignore-upload-failures` was given.
- `snap skip`: the skipped build passed.
- `snap download`: the images are in the directory.
- `sourcemaps inject`: every file with a map has a debug ID, or already had one.
- `sourcemaps upload`: every map with a debug ID was uploaded.
- `releases new`, `releases finalize`, `releases archive` and `releases restore`: Probara created
  or changed the release; for `releases new`, the release may already have existed.
- `releases set-commits`: Probara recorded the commits of the release, or no commit follows
  `--previous-commit` with `--local`.
- `releases deploys new`: Probara recorded the deploy.
- `releases gate`: the release passes its gate. A criterion without a threshold or without enough
  data never fails it.
- `snap wait`: the build is complete: every screenshot is compared. With `--fail-on-changes`, its
  changes, if any, are accepted too.
- `sync gherkin`: Probara answered the sync. With `--dry-run`, the outcome was computed and nothing
  was written.
- `vis` commands: done. `vis create` uploaded and finalized the Vis, and printed it.

**1**

- The report failed: an error answer (401, 403, 409, 422...), or retries ran out on a network
  error, a timeout, 429 or 5xx ([network](network.md)).
- A partial report: some chunks were recorded, then one failed; the run is left open.
- Results core could not convert (`invalid`), in a real import or in a dry run. The CLI skips
  the testcases it cannot turn into a result (with a warning), so this is a bug in the CLI:
  please [report it](https://github.com/cynch-me/probara-sdk/issues).
- An attachment upload failed after its retries.
- The run could not be closed after the uploads.
- `run create` or `run close` failed.
- `snap finalize`: Probara refused it (404 when no build has the name and the nonce, 409 while no
  machine has sent its screenshots or when the build failed, 422 for a build with a shard total),
  or retries ran out. One such build is enough, and the others are finalized all the same. Finalizing again is safe.
- `snap upload`: an image file that is not a PNG, JPEG, WebP, AVIF or GIF (nothing was sent); or
  Probara refused the build or an upload (409 past the plan's monthly screenshots), or retries ran
  out.
- A Snap command without a token whose job Probara did not let in: the log says what to turn on
  ([CI page](ci/snap.md#when-probara-refuses-the-job)).
- `snap skip`: Probara refused the build, or retries ran out.
- `snap download`: no build matched, or it is not compared yet; Probara refused a screenshot (a
  token without access to them gets 403), or retries ran out. The files already read stay in the
  directory.
- `sourcemaps inject`: a map that is not a source map (not JSON, or an index map with sections);
  its file is left as it was, and the others are injected.
- `sourcemaps upload`: Probara refused a map (such as one over 25 MB), or retries ran out; the
  other maps were uploaded.
- `releases new`, `releases finalize`, `releases archive` and `releases restore`: Probara refused
  the request (404 for an unknown release, 422 for an invalid version or value), or retries ran
  out.
- `releases set-commits`: Probara refused the commits (422 for a repository that is not linked to
  the project or a commit GitHub does not have, 409 for a GitHub connection to reconnect, 503 while
  GitHub cannot be reached), or retries ran out.
- `releases deploys new`: Probara refused the deploy (404 for an unknown project, 422 for an invalid
  value), or retries ran out.
- `releases gate`: the release fails its gate, at least one criterion failed. Here 1 is not a
  reporting failure: Probara answered, and the output says which criterion failed and why.
- `snap wait`: the build ended with an error or expired, or `--max-wait` passed first; no build
  matched; or Probara refused the request, or retries ran out. Waiting again is safe.
- `sync gherkin`: Probara refused the sync (an error answer, such as 422 for a `@probara:` tag that
  names an unknown case), or retries ran out. A refused sync writes nothing: fix the cause and run
  it again.
- `vis` commands: Probara refused the call (an app token gets 403, a Vis that does not exist 404),
  or retries ran out. A `vis create` that fails after the Vis was created deletes it again; when
  even that fails, the log says so, and Probara deletes the pending Vis seven days after its
  creation. `vis delete` exits 1 when the answer to its question is not `y`.
- With `--results-file`, the results that were not sent are in that file (or its first free
  sibling): send them with [`probara import results`](commands.md#probara-import-results). A
  failed `import results` rewrites each file that failed with the results still unsent; the files
  it sent are deleted.

Running the same command again is not always harmless: a re-run of `import junit` creates a new run
unless `--run-ulid` is given, and results sent again into the same run are recorded again (the run
case keeps the last outcome). When the failed import left its run open, the last log line names
the run: for a new run, with the `--run-ulid` that imports into it; for a run given with
`--run-ulid` or `PROBARA_RUN_ULID`, with a reminder that running the same command again sends
every result into it again. A failed `run create` may have created
a run: the log says so and links the project's runs.

**2**

- An unknown option, a missing or invalid value (`--timeout soon`, `--dialect cobol`), or a
  `--token` flag.
- Not configured: no `PROBARA_API_TOKEN`, or no project.
- A configuration problem core found (`run.ulid is not a ULID`, a base URL that is not http(s)).
- No file matched the paths, or a file could not be read, is not well-formed XML, or is not a
  JUnit report. Every file is checked before anything is sent.
- `import results` with a directory, or a file that cannot be read, is not JSON, is not a results
  file of version 1, or holds settings core refuses. Every file is checked before anything is
  sent. No file matching is not an error for `import results` (exit 0).
- `validate junit` and `validate bazel` with a file that cannot be imported, or when no file matched.
- `import bazel` with a file that is not a build event file; `import xcresult` with a bundle anywhere but
  on macOS, or a bundle `xcresulttool` cannot read.
- `run create` with `PROBARA_RUN_ULID` already set; `run close` without a run.
- `snap finalize` without a nonce, when the CI names none either.
- `snap upload` without a directory, or with one that is missing or, without `--allow-empty`, holds no image; a file of
  a type Probara does not take, or a `.probara.json` that cannot be used; a file a run saved that is missing, or one outside
  of the folder; a
  `--viewport` or `--shard` that does not parse; no full commit or no branch known (set
  `PROBARA_COMMIT` and `PROBARA_BRANCH` outside a CI).
- `snap skip`, or `snap finalize --skip-if-empty`, without a full commit or a branch.
- `snap download` with a `--build` that is not a ULID, with nothing that names the build, with `--branch` or `--mode` and
  no `--reference`, or into a directory that is not empty.
- `sourcemaps inject` or `sourcemaps upload` without a directory, or with one that is missing or
  holds no `.js`, `.mjs` or `.cjs` file with a source map; `sourcemaps upload` without `--release`,
  or with no map that has a debug ID.
- `releases new`, `releases finalize`, `releases archive` or `releases restore` without a version,
  or with a `--released` that is not an ISO 8601 time with its offset or unix seconds.
- `releases set-commits` without `--release`, without exactly one of `--auto`, `--commit` and
  `--local`, with a `--commit` that is not `<owner/name>@<sha>`, or, for `--auto` and `--local`,
  outside a git repository or with an origin remote that is not on GitHub.
- `releases deploys new` without a version or `--environment`, with a `--started` or `--finished`
  that is not an ISO 8601 time with its offset or unix seconds, or with `--started` after
  `--finished`.
- `releases gate` without a version or with an unknown `--period`; or Probara refused the
  evaluation (404 for an unknown release, 403 for an app token), or retries ran out. No gate was
  evaluated, so a deploy job does not read it as a failed gate.
- `snap wait` with a `--build` that is not a ULID, or with nothing that names the build: no
  `--build`, no nonce, and no nonce or commit the CI gives.
- `import cucumber`: a file that is not a Cucumber JSON report, or a feature file it names that does
  not parse. Every file is checked before anything is sent.
- `sync gherkin`: a glob that matches no file, a file that does not parse or is outside
  `--root-dir`, a step keyword that is not English, a Feature or scenario without a name, two
  scenarios with one automation key (both lines are named), more than 1,000 scenarios or 20
  arguments. Every file is checked before anything is sent, so nothing is archived.
- `vis` commands: an id that is neither a ULID nor a display ID such as `VIS-12`. `vis create`: a
  file that is not an MP4, WebM, PNG, JPEG or WebP, a screenshot over 10 MiB, a video whose length
  is not in the file and no `--duration-ms`, a bad `--metadata` pair, or a `--playwright-trace`
  that cannot be read (nothing is sent, the video included). `vis delete` without `--yes` when
  stdin is not a terminal.

**3**

- `import junit`, `import cucumber`, `import bazel` or `import xcresult` with
  `--fail-on-failed-tests`: the results were sent, and at least one that is not quarantined was `failed` or
  `blocked`, or Vitest 5 left out an unhandled error (see [Vitest](junit.md#vitest)). It also exits
  3 with `PROBARA_ENABLED=false`, for the same reasons, and in a dry run when the
  real import would.

**The code of `--test-exit-code`**

- The same imports with `--test-exit-code` (or `PROBARA_TEST_EXIT_CODE`) and a code that is not 0:
  something besides quarantined tests explains it, or nothing in the reports does. It wins over 1 and 3,
  since the tests failed whether or not Probara could be reached; and with `--allow-empty` it is kept
  when no file matched.

**4**

- `snap wait --fail-on-changes`, the build is complete, and it has changes its review did not
  accept: none reviewed yet, or rejected. Accept them in Probara, then run the job again. Codes 1
  and 2 win.

<!-- output: import -->

```text
$ probara import junit junit.xml --fail-on-failed-tests
[probara] junit.xml: jest, 10 results
[probara] Results: 10 (7 passed, 2 failed, 1 skipped, 0 blocked)
[probara] Project: SHOP
[probara] Run: new run "Automated run 2026-09-29 14:05 UTC"
[probara] Base URL: https://app.probara.net
[probara] Missing cases: created
[probara] Attachments: on
[probara] Recorded 10 results (10 new cases, 0 unmatched) in R-1 (closed): https://app.probara.net/projects/SHOP/runs/R-1
[probara] Exit 3: 2 results failed or blocked (--fail-on-failed-tests)
```

The last log line always explains a non-zero exit, and `--json` has the code in `exitCode`.

## Making CI pass or fail on purpose

**Report even when the tests failed.** Run the import in a step that runs after a failed test
step: `if: always()` in GitHub Actions, `when: always` in GitLab, `post { always { ... } }` in
Jenkins, `condition: always()` in Azure Pipelines, `when: always` in CircleCI, an `after-script`
in Bitbucket, and a separate step with `allow_dependency_failure` in Buildkite. Each
[CI guide](../README.md#documentation) shows it.

**Fail the job on failed tests, or on an unhandled error left out, from the import step**, when the
test step itself does not fail (it ignores its exit code, or the tests ran elsewhere):

```bash
probara import junit junit.xml --fail-on-failed-tests # exit 3
```

**Never fail the job because of reporting**:

```bash
probara import junit junit.xml || true
```

Most CIs also have a switch for one step: `continue-on-error: true` (GitHub Actions),
`allow_failure: true` (GitLab), `continueOnError: true` (Azure Pipelines).

**Tolerate a Probara outage, but not a broken command.** Exit 1 is a runtime failure; exit 2 means
the step is misconfigured and will never work. Let only 1 through:

```bash
probara import junit junit.xml || test $? -eq 1
```

## See also

- [Troubleshooting](troubleshooting.md): what to do about each failure.
- [Network](network.md): retries and timeouts before a code 1.
- [Commands](commands.md): the exit codes in each `--help`.
