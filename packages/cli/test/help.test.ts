import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OPTIONS, optionsOf } from '../src/options.js';
import { runCli } from './support/run-cli.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

describe('probara --version', () => {
  it('prints the version of the package on stdout', async () => {
    const result = await runCli(['--version']);

    expect(result).toEqual({ exitCode: 0, stdout: `${manifest.version}\n`, stderr: '' });
  });
});

describe('probara --help', () => {
  it('lists the commands on stdout', async () => {
    const result = await runCli(['--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Usage: probara <command> [options]');
    expect(result.stdout).toMatch(/^ {2}import junit <paths\.\.\.> +Import JUnit XML/m);
  });

  it('is what -h prints too', async () => {
    expect((await runCli(['-h'])).stdout).toBe((await runCli(['--help'])).stdout);
  });

  it('is a usage error (2) without a command, with the help on stderr', async () => {
    const result = await runCli([]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage: probara <command> [options]');
  });

  it('is a usage error (2) on an unknown command, pointing at --help', async () => {
    const top = await runCli(['upload']);
    const nested = await runCli(['import', 'xunit']);

    expect(top.exitCode).toBe(2);
    expect(top.stderr).toContain('[probara] Unknown command "upload". Run "probara --help"');
    expect(nested.exitCode).toBe(2);
    expect(nested.stderr).toContain(
      '[probara] Unknown command "import xunit". Run "probara import --help"',
    );
  });
});

describe('probara import --help', () => {
  it('lists junit', async () => {
    const result = await runCli(['import', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: probara import <format> [options]');
    expect(result.stdout).toMatch(/^ {2}junit <paths\.\.\.> +Import JUnit XML/m);
  });
});

describe('probara import junit --help', () => {
  it('documents every option of the command from the registry, with its variable and default', async () => {
    const result = await runCli(['import', 'junit', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: probara import junit [options] <paths...>');
    const flat = result.stdout.replace(/\s+/g, ' ');
    const options = optionsOf('import junit');
    expect(options.length).toBeGreaterThan(20);
    for (const option of options) {
      // Long descriptions wrap: match the words.
      expect(flat).toContain(option.description);
      if (option.env !== undefined) expect(result.stdout).toContain(`env: ${option.env}`);
      if (option.default !== undefined) expect(flat).toContain(`default: ${option.default}`);
      if (option.choices !== undefined) {
        // The values line wraps at the help width once the list is long enough: match the words.
        expect(result.stdout).toMatch(new RegExp(`values: ${option.choices.join(',\\s+')}`));
      }
    }
    expect(result.stdout).toMatch(/^ {2}--project <code> +/m);
    expect(result.stdout).toMatch(/^ {2}--\[no-\]close-run +/m);
    expect(result.stdout).toMatch(/^ {2}--no-source +/m);
    expect(result.stdout).toMatch(/^ {2}--tag <tag> +.*repeatable/m);
    expect(result.stdout).toMatch(/^ {2}-h, --help +/m);
    // The token is documented as a variable only.
    expect(result.stdout).toContain('PROBARA_API_TOKEN');
    expect(result.stdout).not.toMatch(/--token/);
    expect(result.stdout).toContain('Exit codes:');
  });

  it('wins over every other argument', async () => {
    const result = await runCli(['import', 'junit', 'missing.xml', '--frobnicate', '-h']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: probara import junit');
  });
});

describe('the exit codes in the help', () => {
  it('never promises that re-running an import after exit 1 is safe', async () => {
    const help = (await runCli(['import', 'junit', '--help'])).stdout;

    expect(help).not.toMatch(/retrying may help/i);
    expect(help).toMatch(/^ {2}1 +Reporting to Probara failed/m);
    expect(help.replace(/\s+/g, ' ')).toContain(
      'a re-run creates a new run unless --run-ulid is given, and results sent again into the same run are recorded again (each run case keeps the last outcome)',
    );
  });

  it('lists exit code 3 only for the command that has --fail-on-failed-tests', async () => {
    const importHelp = (await runCli(['import', 'junit', '--help'])).stdout;
    expect(importHelp).toMatch(/^ {2}3 +A test that is not quarantined failed or was blocked/m);
    expect(importHelp).toMatch(/^ {2}--fail-on-failed-tests +/m);

    for (const command of [
      ['run', 'create'],
      ['run', 'close'],
    ]) {
      const help = (await runCli([...command, '--help'])).stdout;
      expect(help).toMatch(/^ {2}2 +Usage/m);
      expect(help).not.toMatch(/^ {2}3 +/m);
      expect(help).not.toContain('--fail-on-failed-tests');
    }
  });

  it('says import results exits 0 when no file matched, and 2 only for a file it cannot import', async () => {
    const help = (await runCli(['import', 'results', '--help'])).stdout;
    const flat = help.replace(/\s+/g, ' ');

    expect(help).toContain('Usage: probara import results [options] <paths...>');
    expect(flat).toMatch(/ 0 [^]*no results file matched \(nothing was left unsent\)/);
    expect(flat).toMatch(/ 2 Usage[^]*a directory[^]*not a results file/);
    expect(flat).not.toContain('no file matched, invalid XML');
    expect(flat).toContain("probara import results 'probara-results*.json'");
    expect(flat).toContain('An attachment whose upload failed is gone with it');
  });

  it('warns that a failed run create may have created a run', async () => {
    const create = (await runCli(['run', 'create', '--help'])).stdout;
    const close = (await runCli(['run', 'close', '--help'])).stdout;

    for (const help of [create, close]) {
      expect(help).not.toMatch(/retrying may help/i);
      expect(help).not.toContain('--run-ulid is given');
    }
    expect(create.replace(/\s+/g, ' ')).toContain('a failed create may have created a run');
  });
});

describe('the environment in the help', () => {
  it('never says PROBARA_ENABLED=false always exits 0: input errors exit 2, failed tests 3', async () => {
    const flat = async (args: string[]) =>
      (await runCli([...args, '--help'])).stdout.replace(/\s+/g, ' ');
    const importHelp = await flat(['import', 'junit']);
    const runHelps = [await flat(['run', 'create']), await flat(['run', 'close'])];

    expect(importHelp).toContain(
      'PROBARA_ENABLED false turns reporting off: nothing is sent. The files are still read, so a missing or invalid file exits 2, and --fail-on-failed-tests still exits 3 when a test failed or an unhandled error was left out.',
    );
    for (const help of runHelps) {
      expect(help).toContain(
        'PROBARA_ENABLED false turns reporting off: nothing is sent, and the exit code is 0 unless the command line is wrong (exit 2).',
      );
    }
    for (const help of [importHelp, ...runHelps]) {
      expect(help).not.toContain('nothing is sent and the exit code is 0');
    }
  });
});

describe('the run create example', () => {
  it('assigns the ULID first, then exports it, so a failed creation is not hidden', async () => {
    const help = (await runCli(['run', 'create', '--help'])).stdout;

    expect(help).toContain(
      '\nExample:\n  PROBARA_RUN_ULID=$(probara run create --run-name "Nightly")\n  export PROBARA_RUN_ULID\n\nOptions:',
    );
    expect(help).not.toContain('export PROBARA_RUN_ULID=$(');
    expect((await runCli(['run', 'close', '--help'])).stdout).not.toContain('Example:');
  });
});

describe('per-command details of a shared option', () => {
  it('says that case ids use the project in the import help only', async () => {
    const importHelp = (await runCli(['import', 'junit', '--help'])).stdout;
    const createHelp = (await runCli(['run', 'create', '--help'])).stdout;
    const closeHelp = (await runCli(['run', 'close', '--help'])).stdout;

    expect(importHelp).toMatch(
      /^ {2}--project <code> +Project code, such as SHOP; case ids in test names use it$/m,
    );
    expect(createHelp).toMatch(/^ {2}--project <code> +Project code, such as SHOP$/m);
    expect(closeHelp).toMatch(/^ {2}--project <code> +Project code, such as SHOP$/m);
  });
});

describe('the options of the Snap commands', () => {
  it('show the default and the variable each command has', async () => {
    const helpOf = async (command: string) =>
      (await runCli(['snap', command, '--help'])).stdout.replace(/\s+/g, ' ');
    expect(await helpOf('finalize')).toContain('default: every build of the nonce');
    expect(await helpOf('wait')).toContain('PROBARA_SNAP_BUILD_NAME default: default');
    const download = await helpOf('download');
    expect(download).toContain(
      "Branch of --reference, or a quoted pattern such as 'release/*'; without it, the base branch of the project, or any branch with --mode monitoring",
    );
    expect(download).not.toContain('PROBARA_BRANCH');
  });
});

describe('the options registry', () => {
  it('gives each option a flag unique within each of its commands, a description and at least one command', () => {
    for (const command of new Set(OPTIONS.flatMap((option) => option.commands))) {
      const flags = optionsOf(command).map((option) => option.name);
      expect(new Set(flags).size, command).toBe(flags.length);
    }
    for (const option of OPTIONS) {
      expect(option.description).not.toBe('');
      expect(option.commands.length).toBeGreaterThan(0);
    }
  });
});
