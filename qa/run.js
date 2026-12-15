import { checkCapitalization } from './capitalization.js';
import { checkIndexes } from './indexes.js';
import { checkConstraints } from './constraints.js';
import { postgresVersion } from './config.js';
import { run, format, authoredSql, sqlFiles } from './format.js';
import { checkPlv8 } from './javascript.js';
import { checkFeatureCoverage } from './feature-coverage.js';
import { checkSdkCoverage } from './sdk-coverage.js';
import { checkKernelOwner } from './kernel-owner.js';
import { checkSettings } from './settings.js';
import { markdown } from './markdown.js';
import { checkBacklog } from './backlog.js';

try
{
  const stage = process.argv[2] || 'all';
  if (!['all', 'static', 'integration'].includes(stage)) throw new Error('Expected all, static or integration');
  if (stage !== 'integration')
  {
    console.log('Static checks');
    let failed = false;
    const check = fn =>
    {
      try
      {
        fn();
      }
      catch (e)
      {
        console.error(e.message); failed = true;
      }
    };
    check(() => format());
    check(checkConstraints);
    check(checkIndexes);
    check(checkCapitalization);
    check(() => run('docker', ['run', '--rm', '--label', `eventlog.qa.run=${process.env.QA_RUN_ID || 'ci'}`, '--cpus', '0.5', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128', '--network', 'none', '-v', `${process.cwd()}:/work:ro`,
      'eventlog-qa-tools:local', 'sqlfluff', 'lint', '--ignore-local-config', '--config', '/work/.sqlfluff', ...authoredSql()]));
    check(() => run('node_modules/.bin/squawk', ['--reporter', 'gcc', '--pg-version', postgresVersion, '--config', 'qa/squawk.toml', ...sqlFiles('sql'), ...sqlFiles('lineage')]));
    if (sqlFiles('migrations').length) check(() => run('node_modules/.bin/squawk', ['--reporter', 'gcc', '--pg-version', postgresVersion, '--config', 'qa/migrations-squawk.toml', ...sqlFiles('migrations')]));
    check(checkPlv8);
    check(checkFeatureCoverage);
    check(checkSdkCoverage);
    check(checkKernelOwner);
    check(checkSettings);
    check(() => markdown());
    check(checkBacklog);
    check(() => run('node', ['--test', 'qa/capacity-core.test.js', 'qa/settings.test.js', 'qa/server-log.test.js', 'qa/environment.test.js', 'qa/due-drain.test.js', 'qa/backlog.test.js', 'qa/reservation.test.js']));
    if (failed) throw new Error('Static checks failed');
  }
  if (stage !== 'static')
  {
    const { integration } = await import('./integration.js');
    const flag = process.argv.indexOf('--only');
    const only = flag < 0 ? [] : (process.argv[flag + 1] ?? '').split(',').filter(Boolean);
    if (flag >= 0 && !only.length) throw new Error('--only needs probe names, such as --only pacer');
    await integration(only);
  }
  console.log('QA PASS');
}
catch (error)
{
  console.error(`QA FAIL: ${error.stack || error.message}`);
  process.exitCode = 1;
}
