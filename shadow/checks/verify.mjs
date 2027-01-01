// Run only with a disposable local PostgreSQL instance. The integration suite
// creates separate, randomly named databases and drops them after each case.
import {existsSync,readdirSync} from 'node:fs';
import {run} from 'node:test';
import {spec} from 'node:test/reporters';
import {chromium} from 'playwright';

const url=URL.canParse(process.env.TEST_DATABASE_URL)?new URL(process.env.TEST_DATABASE_URL):null;
if(!url||url.protocol!=='postgres:'||url.hostname!=='127.0.0.1'||url.pathname!=='/postgres'||
   !url.username||!url.password||url.search||url.hash){
  throw Error('Set TEST_DATABASE_URL to a disposable local PostgreSQL instance at 127.0.0.1, database postgres.');
}
process.env.NODE_ENV='test';
const browser=process.env.CHROMIUM_PATH||[chromium.executablePath(),'/usr/bin/chromium'].find(existsSync);
if(!browser||!existsSync(browser))throw Error('Install Chromium with npx playwright install chromium or set CHROMIUM_PATH.');
process.env.CHROMIUM_PATH=browser;

const paths=readdirSync('test').sort().map(file=>'test/'+file);
for(const [suffix,concurrency] of [['.test.js',3],['.browser.js',2]]){
  const files=paths.filter(file=>file.endsWith(suffix));
  if(!files.length)throw Error('Missing test suite '+suffix);
  const tests=run({files,concurrency});
  // A green run cannot silently omit an integration or browser test.
  let complete=false;
  tests.on('test:summary',({file,success,counts})=>{
    if(!file)complete=success&&counts.tests>0&&counts.passed===counts.tests;
  });
  for await (const line of tests.compose(spec))process.stdout.write(line);
  if(!complete){
    console.error('Incomplete or failed suite '+suffix);
    process.exitCode=1;
    break;
  }
}
