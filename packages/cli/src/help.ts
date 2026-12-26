/** The `--help` of every command, generated from the options registry. */
import { EXIT_CODES } from './exit-codes.js';
import { describeOption, optionsOf, type CommandName, type OptionSpec } from './options.js';

interface CommandHelp {
  usage: string;
  summary: string;
  /** Paragraphs after the usage line. */
  details: readonly string[];
  /** Lines of a shell example, printed as they are (never wrapped). */
  example?: readonly string[];
  /** Variables the command reads that have no flag. */
  environment: readonly (readonly [string, string])[];
}

const TOKEN_VARIABLE = [
  'PROBARA_API_TOKEN',
  'The API token (required). There is no flag for it: a command line leaks.',
] as const;
/** A Snap build may be sent with what the CI job itself is, when it has no token. */
const SNAP_TOKEN_VARIABLE = [
  'PROBARA_API_TOKEN',
  'The API token, or an upload key of the project. Without one, a GitHub Actions job signs in itself: with the permission id-token: write, or as the pull request of a fork. There is no flag for it: a command line leaks.',
] as const;
/** What reports a pull request from a fork, whose job has no secret. */
const FORK_TOKEN_VARIABLE = [
  'PROBARA_GITHUB_TOKEN',
  'Else GITHUB_TOKEN. Without PROBARA_API_TOKEN, reports a pull request from a fork in GitHub Actions, when the project takes them.',
] as const;
/** The Vis endpoints act as a person: an app token, bound to a reporting app, is refused there. */
const VIS_TOKEN_VARIABLE = [
  'PROBARA_API_TOKEN',
  'A personal API token (required): app tokens (probara_app_...) cannot use these commands. There is no flag for it: a command line leaks.',
] as const;
/** What signs a job in without a token uploads only: reading the images of a build takes a token. */
const IMAGE_TOKEN_VARIABLE = [
  'PROBARA_API_TOKEN',
  'The API token (required): an app token with the test-reporting scope, an upload key of the project, or a personal one. There is no flag for it: a command line leaks.',
] as const;
const ENABLED_OFF = 'false turns reporting off: nothing is sent';
/**
 * An import still reads and checks its files, and fails on failed tests or on the unhandled errors
 * it left out, while reporting is off.
 */
const IMPORT_ENABLED_VARIABLE = [
  'PROBARA_ENABLED',
  `${ENABLED_OFF}. The files are still read, so a missing or invalid file exits 2, and --fail-on-failed-tests still exits 3 when a test failed or an unhandled error was left out.`,
] as const;
const ENABLED_RUN_VARIABLE = [
  'PROBARA_ENABLED',
  `${ENABLED_OFF}, and the exit code is the command's.`,
] as const;
const ENABLED_VARIABLE = [
  'PROBARA_ENABLED',
  `${ENABLED_OFF}, and the exit code is 0 unless the command line is wrong (exit 2).`,
] as const;

/** What every import that takes `--fail-on-failed-tests` says of quarantine. */
const QUARANTINE_GATE =
  'With --fail-on-failed-tests, a test quarantined in Probara does not fail the command: the exit code is 0 when every failure is quarantined, nothing else failed and Probara recorded them. --test-exit-code does the same with the exit code of the test command, so a crash its report does not show still fails the job.';

const TIMESTAMP_LIMITS =
  'A timestamp in the future, or over an hour, 24 hours or 30 days old, is a warning too: Probara compares the runs of a test by when it ran.';

export const COMMAND_HELP: Readonly<Record<CommandName, CommandHelp>> = {
  run: {
    usage: 'probara run [options] -- <command...>',
    summary: 'Run a test command, and exit 0 when only quarantined tests failed',
    details: [
      'Runs the command with its input and output untouched, sends the reports it writes to one Probara run, and exits with its exit code. When the command failed only because of tests quarantined in Probara, the exit code is 0. Wrap the test command alone, not a script that also builds or lints: what the reports do not say cannot be told apart.',
      'Name each report with --junit, --cucumber, --bazel or --xcresult: files, directories or globs, quoted so the shell leaves them to probara. A report that was there before the command, a missing, empty or cut one, a failure outside a test, an exit code the tool does not use for failed tests, a signal, or Probara out of reach keep the exit code of the command.',
      'Cypress needs no report: the Probara reporter of the command (@probara/cypress-reporter) sends the results and decides. The reporters of Playwright, Jest, Vitest and Cucumber change the exit code themselves and need no probara run.',
      'probara run create and probara run close manage a run that several jobs share.',
    ],
    example: [
      'probara run --junit "reports/*.xml" -- pytest --junitxml=reports/pytest.xml',
      'probara run --bazel bep.json -- bazel test //... --build_event_json_file=bep.json',
      'probara run -- cypress run',
    ],
    environment: [TOKEN_VARIABLE, FORK_TOKEN_VARIABLE, ENABLED_RUN_VARIABLE],
  },
  'import junit': {
    usage: 'probara import junit [options] <paths...>',
    summary: 'Import JUnit XML files into one Probara run',
    details: [
      'Each path is a file, a directory (every *.xml beneath it) or a glob, relative to the current directory. Quote globs so the shell leaves them to probara. Every file is parsed before anything is sent: one invalid file sends nothing.',
      'Tests link to cases by a probara_case property or by a <PROJECT>-<n> id in their name; the others match by automation key, and missing cases are created.',
      QUARANTINE_GATE,
    ],
    environment: [TOKEN_VARIABLE, FORK_TOKEN_VARIABLE, IMPORT_ENABLED_VARIABLE],
  },
  'import results': {
    usage: 'probara import results [options] <paths...>',
    summary: 'Send results files: the results a reporter or an import could not send',
    details: [
      'A reporter or import with --results-file (PROBARA_RESULTS_FILE) writes the results it could not send to that JSON file, or every result while reporting is off; when a file is already there, it writes the first free sibling (probara-results-2.json, ...). This sends them, into the runs each file names (or the run it describes), with its project and settings; flags, then PROBARA_* variables, win over each file.',
      "Each path is a file or a glob, relative to the current directory: quote globs so the shell leaves them to probara, as in probara import results 'probara-results*.json'. Every file is read and checked before anything is sent: one that cannot be imported sends nothing. When no file matches, nothing was left unsent: the exit code is 0.",
      'Each file is consumed on its own: once every result in it was sent, it is deleted with its <name>-attachments folder; otherwise it is rewritten with only the results still unsent, so running this again never sends a result twice. An attachment whose upload failed is gone with it: the file no longer holds its result. --dry-run and PROBARA_ENABLED=false leave every file as it is.',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'import cucumber': {
    usage: 'probara import cucumber [options] <paths...>',
    summary: 'Import Cucumber JSON reports as the results of their scenarios',
    details: [
      'Reads the Cucumber JSON that cucumber-js (--format json), Cucumber-JVM and playwright-bdd write. Each path is a file, a directory (every *.json beneath it) or a glob, relative to the current directory. Every file is read and checked before anything is sent: one invalid file sends nothing.',
      'A scenario is keyed the way probara sync gherkin keys it: its feature file, read under --root-dir, gives its Feature and Scenario names, and each row of a Scenario Outline is a result with the Examples values as its parameters. A feature file that is not there keys the scenarios by the names in the report.',
      QUARANTINE_GATE,
    ],
    environment: [TOKEN_VARIABLE, FORK_TOKEN_VARIABLE, IMPORT_ENABLED_VARIABLE],
  },
  'import bazel': {
    usage: 'probara import bazel [options] <paths...>',
    summary: 'Import the tests of a Bazel build from its build events',
    details: [
      'Each path is a build event file, or a glob: JSON (--build_event_json_file) or binary (--build_event_binary_file). The test.xml of every attempt it names is read, so run it on the machine of the build; with remote execution, build with --remote_download_regex=.*/test.xml.',
      'A target from the cache did not run: its results are not reported. A test without a file has its target as the file, and its code owners are those of the package of the target. A target without a test.xml is one test.',
      QUARANTINE_GATE,
    ],
    example: [
      'bazel test //... --build_event_json_file=bep.json || true',
      'probara import bazel bep.json --fail-on-failed-tests',
    ],
    environment: [TOKEN_VARIABLE, FORK_TOKEN_VARIABLE, IMPORT_ENABLED_VARIABLE],
  },
  'import xcresult': {
    usage: 'probara import xcresult [options] <paths...>',
    summary: 'Import the tests of Xcode result bundles',
    details: [
      'Each path is an .xcresult bundle, a directory (every bundle beneath it) or a glob. A bundle is read with xcresulttool, which needs macOS and Xcode 16 or later. Anywhere else, give the JSON it writes: xcrun xcresulttool get test-results tests --path App.xcresult > tests.json.',
      'The xUnit files of swift test --xunit-output are JUnit files: probara import junit reads them, with the same names.',
      'Neither says where a test is declared: the .swift files under --root-dir (at most 5,000, without build folders) are read to send its file and its code owners. Run the import in the checkout of the tests.',
      QUARANTINE_GATE,
    ],
    example: ['probara import xcresult build/App.xcresult --fail-on-failed-tests'],
    environment: [TOKEN_VARIABLE, FORK_TOKEN_VARIABLE, IMPORT_ENABLED_VARIABLE],
  },
  'validate junit': {
    usage: 'probara validate junit [options] <paths...>',
    summary: 'Check JUnit files before importing them',
    details: [
      'Each path is a file, a directory (every *.xml beneath it) or a glob. Prints whether each file can be imported, and warns about what makes its results worse: tests without a name, a time, a timestamp or a file, tests that share a name, and counts that do not add up. Nothing is sent, and no token is needed.',
      TIMESTAMP_LIMITS,
    ],
    environment: [],
  },
  'validate bazel': {
    usage: 'probara validate bazel [options] <paths...>',
    summary: 'Check Bazel build event files before importing them',
    details: [
      'Each path is a build event file, or a glob: JSON (--build_event_json_file) or binary (--build_event_binary_file). Prints how many tests each file gives, with the test.xml files it names, and warns about what the import would do without: a target without a test.xml, a target from the cache, a cut file, a failure outside the tests. Nothing is sent, and no token is needed.',
      TIMESTAMP_LIMITS,
    ],
    environment: [],
  },
  'run create': {
    usage: 'probara run create [options]',
    summary: 'Create a run for sharded CI and print its ULID',
    details: [
      'Create the run once, before the shards: pass its ULID to every shard as PROBARA_RUN_ULID, and close it with probara run close once every shard reported. On success stdout holds the ULID alone. Assign it first, then export it: an export with the command inside exits 0 even when the creation failed.',
    ],
    example: [
      'PROBARA_RUN_ULID=$(probara run create --run-name "Nightly")',
      'export PROBARA_RUN_ULID',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'run close': {
    usage: 'probara run close [options]',
    summary: 'Close a run once every shard reported into it',
    details: [
      'Closes the run of --run-ulid (PROBARA_RUN_ULID). Without one, in GitHub Actions, it closes the run the jobs of its workflow run reported into. That is only needed when the jobs leave it open (PROBARA_CLOSE_RUN=false): run it in a final job, with needs on every test job and if: always(). A job that reports after it opens the run again.',
      'A run that is already closed (or aborted) counts as closed: the exit code is 0.',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'sync gherkin': {
    usage: 'probara sync gherkin [options] <globs...>',
    summary: 'Sync the Gherkin scenarios of .feature files with the synced cases of a project',
    details: [
      'Each argument is a file, a directory (every .feature file beneath it) or a glob, relative to the current directory: quote globs so the shell leaves them to probara. Every file is parsed with the Gherkin parser before anything is sent: one that does not parse sends nothing. Paths are relative to --root-dir, which should be the repository root so the file links open.',
      'Each scenario is keyed <path> > <Feature> > <Scenario>. A synced case whose scenario is gone is archived, never deleted, and only when its file matches one of the arguments: the cases of other folders are left alone, so each folder can be synced by its own job. A scenario tagged @probara:<ID> is bound to that case, and a case whose content did not change keeps its history when the scenario moves.',
    ],
    example: ['probara sync gherkin "features/**/*.feature" --dry-run'],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'snap finalize': {
    usage: 'probara snap finalize [options]',
    summary: 'Finalize the Snap build the jobs of a run joined by a nonce',
    details: [
      'For the jobs that join one Probara Snap build by the nonce they share, without a total: the machines of a Cypress run (snap: true in the reporter options of every machine), and any job with PROBARA_SNAP_NONCE set and no shard. The build is complete once this command says so. Run it in a final job, after every one of them, even when tests failed.',
      'Without a build name (--build-name or PROBARA_SNAP_BUILD_NAME), every build of the nonce is finalized, and each one is logged; with one, only that build. The nonce is the one of --nonce, resolved as the reporter resolves it: without it, the nonce the CI gives. A build that is already finalized counts as finalized.',
      'Exit 0: every build is finalized. Exit 1: Probara refused one or could not be reached, no job sent a build with the nonce, or a build got no screenshots yet; the other builds are finalized all the same. Exit 2: no nonce is known, or the command line is wrong.',
      'A run sharded with --shard (Playwright, Vitest) carries its total and needs no finalize: its last shard completes the build.',
      'With --skip-if-empty, a nonce no job sent a build with gets a skipped build, which passes: for a pipeline whose visual jobs do not always run.',
    ],
    example: [
      'probara snap finalize',
      'probara snap finalize --build-name mobile --nonce "$PIPELINE_ID"',
    ],
    environment: [SNAP_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'snap skip': {
    usage: 'probara snap skip [options]',
    summary: 'Send a Snap build without screenshots, which passes at once',
    details: [
      'For a change that needs no visual test, such as one that only touches the docs, when the status of Probara Snap is a required check: the build passes without comparing anything. Give it the --build-name of the build it stands for.',
      'The build is the one of the commit and the branch the CI builds, or git has checked out (--commit and --branch win).',
    ],
    example: ['probara snap skip', 'probara snap skip --build-name storybook'],
    environment: [SNAP_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'snap download': {
    usage: 'probara snap download [options]',
    summary: 'Write the screenshots of a compared Snap build to a directory',
    details: [
      'Writes every screenshot of the build to a file named as it, in folders at each /, with the extension of its type: cart.png, cart.jpg, cart.aria.yml, cart.json. With --diffs, it writes only what differs: cart.base.png is the baseline, cart.png the screenshot and cart.diff.png the marked changes. The directory must be empty or new. Two screenshots of one name, such as two browsers, are told apart by a number: cart (2).png.',
      'The build is found as probara snap wait finds it: the one of --build; else the newest with the name of --build-name and the nonce of --nonce or of the CI, then of the commit. With --reference, it is the build the next one of the name would be compared with instead, to open it on your machine: on the base branch of the project, or on the branch of --branch. With --mode monitoring, it is a scheduled build, of any branch without --branch. It must be compared already.',
    ],
    example: [
      'probara snap download --build 01J9Z3K4M5N6P7Q8R9S0T1V2W3',
      'probara snap download --diffs --output snap-diffs',
      'probara snap download --reference --build-name storybook',
      "probara snap download --reference --branch 'release/*'",
    ],
    environment: [IMAGE_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'snap wait': {
    usage: 'probara snap wait [options]',
    summary: 'Wait until Probara has compared a Snap build, and exit with its outcome',
    details: [
      'For a CI without the GitHub status Probara posts on the commit: run it after the jobs that send the screenshots. It reads the build every 5 seconds until every screenshot is compared (exit 0), the build ends with an error or expires, or --max-wait passes (exit 1). With --fail-on-changes, a build whose changes its review did not accept exits 4: accept them in Probara, then run the job again. A reference build needs no review and exits 0 unless its review rejected it.',
      'The build is the one of --build; else the newest of --project with the name of --build-name and the nonce of --nonce (PROBARA_SNAP_NONCE); else, without either, the newest with the nonce the CI gives, then the newest of the commit of --commit (PROBARA_COMMIT, else the one the CI builds or git has checked out). A build that no lookup finds exits 1 at once.',
    ],
    example: [
      'probara snap wait --fail-on-changes',
      'probara snap wait --build-name mobile --nonce "$PIPELINE_ID" --max-wait 600',
    ],
    environment: [SNAP_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'snap upload': {
    usage: 'probara snap upload [options] <dir>...',
    summary: 'Send the images of directories as the screenshots of a Snap build',
    details: [
      'Every PNG, JPEG, WebP, AVIF and GIF under the directory, in its folders too, is one screenshot, named by its path from the directory without the extension (checkout/cart.png is checkout/cart). A cart.aria.yml is the ARIA snapshot of cart. --files and --ignore pick others, and texts such as **/*.json, which keep their extension in the name. --browser, --viewport and --color-mode describe them all; a checkout/cart.png.probara.json next to a file describes that one, and wins. Use it for screenshots another tool took, such as the stories of a Storybook.',
      'The build is the one of the commit and the branch the CI builds, or git has checked out (--commit and --branch win). It is compared with the base branch of the pull request, else with the default branch of the repository (--base-branch wins), or with --reference-branch or --reference-commit. With --mode monitoring, it is compared with the latest accepted monitoring build of its name.',
      'A folder a reporter saved its screenshots in (snapOutput or PROBARA_SNAP_OUTPUT) is sent as the reporter would have sent it: the names, the tests, the texts, the traces and the options of the build. Give the folder of every package at once: each build name is a build of its own, and --build-name puts all in one.',
      'The jobs of a run split with --shard join one build by their nonce, and the last shard completes it. The machines of a run split with --parallel, and every job given a --nonce without a --shard, join one build too, which waits for probara snap finalize.',
    ],
    example: [
      'probara snap upload screenshots --browser chromium --viewport 1280x720',
      'probara snap upload screenshots --shard 2/3',
      'probara snap upload packages/*/.probara-snap',
    ],
    environment: [SNAP_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis list': {
    usage: 'probara vis list [options]',
    summary: "List the organization's Vises, newest first",
    details: [
      'Prints one line per Vis: its display ID, kind, status, creation date and title. Only the Vises you can see are listed, and only ready ones unless --status says otherwise. The log line after the list says which page this is and how many Vises match: pass --page for the next one.',
    ],
    example: ['probara vis list --kind video --search checkout'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis get': {
    usage: 'probara vis get [options] <id>',
    summary: 'Show one Vis',
    details: [
      'The id is the ULID of the Vis or its display ID, such as VIS-12. A Vis you cannot see is not found (exit 1).',
    ],
    example: ['probara vis get VIS-12'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis create': {
    usage: 'probara vis create [options] <file>',
    summary: 'Upload a recording or a screenshot as a new Vis',
    details: [
      'The file is an MP4 or WebM video, or a PNG, JPEG or WebP screenshot, recognized by its content. A video is uploaded in parts of 8 MiB, each retried on its own after a transient failure, and needs its length: it is read from the file, and --duration-ms gives it when the file does not record it (a WebM file written by a browser often does not). On success stdout holds the ULID, the display ID and the URL of the Vis, separated by spaces.',
      'With --playwright-trace, the trace archive Playwright recorded with the video is read first: its console messages, network requests (with their headers and bodies when the trace holds them) and the actions of the test (clicks, fills, key presses, navigations) are uploaded as the diagnostics of the Vis, timed from the start of the video. Credentials, cookies, tokens and passwords are redacted before anything leaves the machine, and typed values are masked. A trace that cannot be read sends nothing.',
      'The Vis is created pending and finalized once every file arrived. When an upload fails, the pending Vis is deleted again; if Probara cannot be reached for that either, it deletes the Vis seven days after its creation.',
    ],
    example: [
      'probara vis create test-results/checkout/video.webm \\',
      '  --playwright-trace test-results/checkout/trace.zip --title "Checkout fails"',
    ],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis update': {
    usage: 'probara vis update [options] <id>',
    summary: 'Change the title, description, folder or visibility of a Vis',
    details: [
      'The id is the ULID of the Vis or its display ID, such as VIS-12. Only the options given change. Changing a Vis takes being its creator, or an owner or admin of the organization.',
    ],
    example: ['probara vis update VIS-12 --title "Checkout fails on Safari" --visibility private'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis delete': {
    usage: 'probara vis delete [options] <id>',
    summary: 'Delete a Vis and all its media',
    details: [
      'The id is the ULID of the Vis or its display ID, such as VIS-12. The command shows the Vis and asks for a confirmation on the terminal; --yes deletes without asking, and is required when stdin is not a terminal (in CI). A deleted Vis cannot be restored.',
    ],
    example: ['probara vis delete VIS-12 --yes'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis record': {
    usage: 'probara vis record [options] --cdp <endpoint>',
    summary: 'Record a page of a browser over the Chrome DevTools Protocol as a replay Vis',
    details: [
      'Attaches to a Chromium browser that has a debugging port (started with --remote-debugging-port, or driven by Playwright, Puppeteer or an agent) and records one page: the one --target names, or the only one. The capture script of @probara/vis-capture is injected into the page and into every document it navigates to. It records the page as a DOM replay, with the console, the network requests and the user actions, each timed from the start of the replay. Typed text is masked, password fields are never recorded, and elements marked data-probara-blur are left out. The browser receives the capture script and nothing else.',
      'The recording stops on Ctrl+C or SIGTERM, after --duration, when the page closes, or at the longest recording the plan allows, which the command reads from Probara before the recording starts (60 minutes when Probara does not answer it); a --duration longer than the plan allows stops there too. Then the Vis is created and uploaded: its length is the time recorded, never more than the limit. When Probara still refuses a recording as too long, the Vis keeps the recording up to the plan limit. Credentials, cookies, tokens and passwords are redacted in the page, and again before anything is sent. When nothing was captured, no Vis is created. On success stdout holds the ULID, the display ID and the URL of the Vis, separated by spaces.',
    ],
    example: [
      'probara vis record --cdp http://127.0.0.1:9222 --duration 60 --title "Checkout fails"',
    ],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis recording-links list': {
    usage: 'probara vis recording-links list [options]',
    summary: 'List the recording links you manage, newest first',
    details: [
      'Prints one line per link: its ULID, state, mode, how many recordings it received and its title. You manage the links you created; owners and admins manage every link of the organization. The log line after the list says which page this is and how many links match: pass --page for the next one.',
    ],
    example: ['probara vis recording-links list --state active'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis recording-links get': {
    usage: 'probara vis recording-links get [options] <id>',
    summary: 'Show one recording link and its URL',
    details: [
      'The id is the ULID of the link. A link you do not manage is not found (exit 1). A revoked link has no URL.',
    ],
    example: ['probara vis recording-links get 01KC0000000000000000000R1K'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis recording-links create': {
    usage: 'probara vis recording-links create [options] --title <text>',
    summary: 'Create a recording link: a URL anyone records their screen with, no account needed',
    details: [
      'What someone records with the link arrives as a Vis of the organization, titled --title, in --folder, with --reference kept on it. A one-time link stops working after the first recording; any link stops at --expires, and for good once revoked. On success stdout holds the ULID and the URL of the link, separated by a space.',
      'Each link created counts against the recording links per month of the plan, deleted ones included: past them, Probara refuses the link (exit 1).',
    ],
    example: [
      'probara vis recording-links create --title "Checkout bug" --reference SUP-1042 \\',
      '  --expires 2026-12-31T18:00:00Z',
    ],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis recording-links update': {
    usage: 'probara vis recording-links update [options] <id>',
    summary: 'Change the title, folder, reference, expiry or microphone of a recording link',
    details: [
      'The id is the ULID of the link. Only the options given change; the mode of a link never does. A revoked link cannot change (exit 1).',
    ],
    example: ['probara vis recording-links update 01KC0000000000000000000R1K --expires never'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis recording-links revoke': {
    usage: 'probara vis recording-links revoke [options] <id>',
    summary: 'Stop a recording link for good',
    details: [
      'The id is the ULID of the link. Its URL stops working at once and never works again; the Vises it received are kept. The command shows the link and asks for a confirmation on the terminal; --yes revokes without asking, and is required when stdin is not a terminal (in CI).',
    ],
    example: ['probara vis recording-links revoke 01KC0000000000000000000R1K --yes'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'vis recording-links delete': {
    usage: 'probara vis recording-links delete [options] <id>',
    summary: 'Delete a recording link; the Vises it received are kept',
    details: [
      'The id is the ULID of the link. Its URL stops working, and the link is gone from the list. The command shows the link and asks for a confirmation on the terminal; --yes deletes without asking, and is required when stdin is not a terminal (in CI).',
    ],
    example: ['probara vis recording-links delete 01KC0000000000000000000R1K --yes'],
    environment: [VIS_TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'sourcemaps inject': {
    usage: 'probara sourcemaps inject [options] <dirs...>',
    summary: 'Give the built JavaScript files and their source maps a debug ID',
    details: [
      'Run it on the build output, after the build and before the files are deployed and uploaded. Every .js, .mjs and .cjs file under each directory whose source map is the one its sourceMappingURL comment names, or <file>.map beside it, gets a debug ID: the one its bundler already wrote, as ng build does, or else one derived from its contents. It gets a snippet that hands the debug ID to the Probara error monitoring SDK at runtime, the //# debugId= comment, and "debug_id" in the map, whose mappings shift with the snippet. Files without a map are left alone.',
      'Running it again changes nothing: a file that already has the snippet is skipped, and the same file always gets the same debug ID. Deploy the injected files: the snippet is what links an error to its map.',
    ],
    example: ['probara sourcemaps inject dist'],
    environment: [],
  },
  'sourcemaps upload': {
    usage: 'probara sourcemaps upload [options] <dirs...>',
    summary: 'Upload the source maps with a debug ID for a release',
    details: [
      'Sends the map of every built file that probara sourcemaps inject gave a debug ID to the error monitoring of the project, for --release, gzipped, four at a time, with the URL the file is served at: --url-prefix, then its path from the directory. Probara then shows the frames of the errors in those files as the original source.',
      'A map without a debug ID is left out with a warning; a map Probara refuses fails the command, and the others are still sent.',
      'With --bundle, every built file and its map go in one artifact bundle instead: a zip with a manifest naming each file with its URL, sent for --release and --dist. A map needs no debug ID there: Probara matches the frames of its file by release, dist and URL. Over 1000 files or 64 MB, the files go in several bundles.',
    ],
    example: [
      'probara sourcemaps upload dist --project SHOP --release shop@1.4.2 --url-prefix "~/assets"',
      'probara sourcemaps upload dist --project SHOP --release shop@1.4.2 --dist web --bundle',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases new': {
    usage: 'probara releases new <version> [options]',
    summary: 'Create a release before its events arrive',
    details: [
      'The version is the release as the error monitoring SDK sends it (its release option): at most 200 characters, without a newline, tab, slash, backslash or parenthesis, and not ".", ".." or "latest". Run it in the job that builds the release, before it is deployed.',
      'For a release that already exists, the command logs that it exists and then applies the --ref, --url and release time you passed. --finalize, or --released with a time, creates it already released.',
    ],
    example: [
      'probara releases new shop@1.4.2',
      'probara releases new shop@1.4.2 --ref "$GITHUB_SHA" --url "$CHANGELOG_URL"',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases finalize': {
    usage: 'probara releases finalize <version> [options]',
    summary: 'Mark a release as released',
    details: [
      'Sets the time the release went live: now, or --released. Run it once the release is deployed.',
    ],
    example: [
      'probara releases finalize shop@1.4.2',
      'probara releases finalize shop@1.4.2 --released 2026-11-28T10:00:00Z',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases archive': {
    usage: 'probara releases archive <version> [options]',
    summary: 'Hide a release from the release list',
    details: [
      'An archived release still receives events; it is only left out of the release list until it is restored.',
    ],
    example: ['probara releases archive shop@1.4.2'],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases restore': {
    usage: 'probara releases restore <version> [options]',
    summary: 'Bring an archived release back to the release list',
    details: ['The release shows in the release list again.'],
    example: ['probara releases restore shop@1.4.2'],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases set-commits': {
    usage: 'probara releases set-commits [options]',
    summary: 'Tell Probara which commits a release contains',
    details: [
      'With the commits of a release, an issue of the error monitoring shows its suspect commits, and a commit whose message says fixes ERR-<n> resolves that issue in the release. Give exactly one of --auto, --commit and --local; each repository is a GitHub repository linked to the project, named owner/name.',
      '--auto sends the HEAD commit of the local repository, in the GitHub repository of its origin remote (an https or ssh URL), and --commit names repositories and commits itself: Probara fetches the commits through its GitHub App, from the head of the previous release of that repository, or from the commit before .. in --commit. --local sends the commits of the local git log instead, with their authors, times and changed files: those after --previous-commit, else the last --initial-depth.',
    ],
    example: [
      'probara releases set-commits --release shop@1.4.2 --auto',
      'probara releases set-commits --release shop@1.4.2 --commit acme/shop@4f2a9c1',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases deploys new': {
    usage: 'probara releases deploys <version> new [options]',
    summary: 'Record a deploy of a release to an environment',
    details: [
      'The version is the release as the error monitoring SDK sends it (its release option), and --environment the environment it was deployed to. Run it in the job that deploys, once the deploy is done.',
      'A deploy resolves the issues marked "Resolve on the next deploy" that were seen in its environment; the log names them. --started and --finished take an ISO 8601 time with its offset, such as 2026-11-28T10:00:00Z, or unix seconds.',
    ],
    example: [
      'probara releases deploys shop@1.4.2 new -e production',
      'probara releases deploys shop@1.4.2 new -e staging --url "$CI_JOB_URL"',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'releases gate': {
    usage: 'probara releases gate <version> [options]',
    summary: 'Check a release against the gate of its project',
    details: [
      'The gate is set in the error monitoring settings of the project: thresholds on crash-free users and sessions, new issues, unresolved high-priority issues and the pass rate of the test runs linked to the release. Each criterion is printed with its status (pass, fail, not_enough_data or not_configured) and the reason.',
      'It exits 1 when a criterion fails, so a deploy job can stop there; a criterion without enough data or without a threshold never fails. Probara refusing the evaluation, or not being reached, exits 2.',
    ],
    example: [
      'probara releases gate shop@1.4.2',
      'probara releases gate shop@1.4.2 -e production --period 24h',
    ],
    environment: [TOKEN_VARIABLE, ENABLED_VARIABLE],
  },
  'monitors run': {
    usage: 'probara monitors run <slug> [options] -- <command...>',
    summary: 'Run a cron job with check-ins to its monitor',
    details: [
      'Sends an in_progress check-in to the monitor <slug>, runs the command after -- with the same stdin, stdout and stderr and PROBARA_MONITOR_SLUG set, then sends ok when it exits 0 or error otherwise, with its duration. probara exits with the exit code of the command, or 128 plus the number of the signal that ended it; SIGINT and SIGTERM are passed on to it.',
      'With --schedule or --interval, each check-in creates or updates the monitor with that schedule and the other monitor options; without them, the monitor must exist. Check-ins that cannot be sent are logged and never stop the command.',
    ],
    example: [
      'probara monitors run nightly-backup -s "0 3 * * *" --timezone Europe/Madrid -- ./backup.sh',
      'probara monitors run cleanup --interval "6 hour" -e staging -- node cleanup.js',
    ],
    environment: [
      [
        'PROBARA_ENABLED',
        "false runs the command without check-ins; the exit code is still the command's.",
      ],
    ],
  },
};

const WIDTH = 100;
const INDENT = '  ';

/** `text` wrapped at {@link WIDTH}, each line starting with `indent`. */
function wrap(text: string, indent: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter((part) => part !== '')) {
    if (line !== '' && indent.length + line.length + 1 + word.length > WIDTH) {
      lines.push(`${indent}${line}`);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  if (line !== '') lines.push(`${indent}${line}`);
  return lines;
}

/** How an option is written in the help: `-h, --help`, `--[no-]close-run`, `--tag <tag>`. */
export function optionLabel(option: OptionSpec): string {
  const long =
    option.negation === 'both'
      ? `--[no-]${option.name}`
      : option.negation === 'only'
        ? `--no-${option.name}`
        : `--${option.name}`;
  const flags = option.short === undefined ? long : `-${option.short}, ${long}`;
  return option.value === undefined ? flags : `${flags} ${option.value}`;
}

/** Rows of `[label, description, ...detail lines]`, the descriptions aligned in one column. */
function table(rows: readonly (readonly string[])[]): string[] {
  const column = Math.max(...rows.map(([label = '']) => label.length)) + 2;
  const pad = ' '.repeat(INDENT.length + column);
  return rows.flatMap(([label = '', description = '', ...details]) => {
    const [first = '', ...rest] = wrap(description, pad);
    return [
      `${INDENT}${label.padEnd(column)}${first.slice(pad.length)}`,
      ...rest,
      ...details.flatMap((detail) => wrap(detail, pad)),
    ];
  });
}

function optionRow(option: OptionSpec, command: CommandName): string[] {
  const described = describeOption(option, command);
  const shownDefault = option.commandDefaults?.[command] ?? option.default;
  const description =
    option.type === 'list'
      ? `${described} (repeatable, or comma-separated)`
      : option.type === 'repeatable'
        ? `${described} (repeatable)`
        : described;
  return [
    optionLabel(option),
    description,
    ...(option.choices === undefined ? [] : [`values: ${option.choices.join(', ')}`]),
    ...(option.env === undefined ? [] : [`env: ${option.env}`]),
    ...(shownDefault === undefined ? [] : [`default: ${shownDefault}`]),
  ];
}

/** The exit codes of a command: those of every command, and those of its own. */
function exitCodeRows(command: CommandName): [string, string][] {
  return EXIT_CODES.filter(
    ({ commands }) => commands === undefined || commands.includes(command),
  ).map(({ code, meaning }) => [String(code), meaning]);
}

/** The help of one command. */
export function commandHelp(command: CommandName): string {
  const help = COMMAND_HELP[command];
  return [
    `Usage: ${help.usage}`,
    '',
    `${help.summary}.`,
    ...help.details.flatMap((paragraph) => ['', ...wrap(paragraph, '')]),
    ...(help.example === undefined
      ? []
      : ['', 'Example:', ...help.example.map((line) => `${INDENT}${line}`)]),
    '',
    'Options:',
    ...table(optionsOf(command).map((option) => optionRow(option, command))),
    ...(help.environment.length === 0 ? [] : ['', 'Environment:', ...table(help.environment)]),
    '',
    'Exit codes:',
    ...table(exitCodeRows(command)),
    '',
  ].join('\n');
}

/**
 * The help of a group of commands, such as `probara import`, with the groups inside it as one row
 * each (`[name, summary]`).
 */
export function groupHelp(
  group: string,
  commands: readonly CommandName[],
  subgroups: readonly (readonly [string, string])[] = [],
): string {
  return [
    `Usage: probara ${group} <${group === 'import' ? 'format' : 'command'}> [options]`,
    '',
    'Commands:',
    ...table([
      ...commands.map((command) => {
        const { usage, summary } = COMMAND_HELP[command];
        return [usage.replace(`probara ${group} `, '').replace(' [options]', ''), summary];
      }),
      ...subgroups.map(([name, summary]) => [`${name} <command>`, summary]),
    ]),
    '',
    `Run "probara ${group} <${group === 'import' ? 'format' : 'command'}> --help" for its options.`,
    '',
  ].join('\n');
}

/** The help of `probara` itself, with the groups inside groups as one row each (`[name, summary]`). */
export function rootHelp(
  commands: readonly CommandName[],
  subgroups: readonly (readonly [string, string])[] = [],
): string {
  return [
    'Usage: probara <command> [options]',
    '',
    'Report automated test results to Probara from any CI, manage Probara Vises, upload the source maps and the release commits of error monitoring, and send the check-ins of cron jobs.',
    '',
    'Commands:',
    ...table([
      ...commands.map((command) => {
        const { usage, summary } = COMMAND_HELP[command];
        return [usage.replace('probara ', '').replace(' [options]', ''), summary];
      }),
      ...subgroups.map(([name, summary]) => [`${name} <command>`, summary]),
    ]),
    '',
    'Options:',
    ...table([
      ['-h, --help', 'Show the help (of a command, after its name)'],
      ['--version', 'Print the version'],
    ]),
    '',
    'Run "probara <command> --help" for the options of a command.',
    '',
  ].join('\n');
}
