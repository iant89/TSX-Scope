import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { finish, setEventSink, beginWorkerRegistration, endWorkerRegistration, beginWorkerExecution, workerRegistrationMutationAttempted, countRegisteredTests, type ExecutionEvent } from './index.js';

function send(message: object): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send || !process.connected) { reject(new Error('Parent IPC channel is unavailable')); return; }
    process.send(message, error => error ? reject(error) : resolve());
  });
}
setEventSink((event: ExecutionEvent) => send({kind:'event',event}));
const aliases = JSON.parse(process.env.TSX_SCOPE_ALIASES ?? '{}') as Record<string,string>;
if (Object.keys(aliases).length) register(new URL('./adapter-loader.mjs', import.meta.url), { data: {mappings: aliases} });
beginWorkerRegistration();
try {
  const module = await import(pathToFileURL(process.argv[2]).href);
  if (process.argv[4]) {
    const expected = JSON.parse(process.argv[4]) as { name: string; group: string; desc: string; covers: string[] };
    const actual = module.suite;
    const mismatch = !actual || typeof actual !== 'object' ||
      actual.name !== expected.name || actual.group !== expected.group || actual.desc !== expected.desc ||
      !Array.isArray(actual.covers) || actual.covers.length !== expected.covers.length ||
      actual.covers.some((value: unknown, index: number) => value !== expected.covers[index]);
    if (mismatch) {
      await send({kind:'event',event:{type:'catalog-runtime-error',message:'Runtime suite metadata differs from the statically validated manifest'}});
      await send({kind:'complete'});
      process.exit(0);
    }
  }
  if (endWorkerRegistration()) {
    await send({kind:'event',event:{type:'process-crash',message:'Suite attempted to call finish() or report() during module loading'}});
    await send({kind:'complete'});
    process.exit(1);
  }
  const registeredTests = countRegisteredTests();
  beginWorkerExecution();
  const events = await finish(Number(process.argv[3]));
  const registrationMutationAttempted = workerRegistrationMutationAttempted();
  const completedTests = events.filter(event => event.type === 'test-pass' || event.type === 'test-fail' || event.type === 'test-skip').length;
  const finalRegisteredTests = countRegisteredTests();
  const verified = registeredTests === completedTests && registeredTests === finalRegisteredTests && !registrationMutationAttempted;
  await send({kind:'event',event:{type:'registration-verification',registeredTests,completedTests,finalRegisteredTests,registrationMutationAttempted,verified}});
  if (!verified) {
    await send({kind:'event',event:{type:'process-crash',message:`Test registration was modified or execution did not account for every registered test (initial ${registeredTests}, final ${finalRegisteredTests}, completed ${completedTests})`}});
    await send({kind:'complete'});
    process.exit(1);
  }
  await send({kind:'complete'});
  process.exit(0);
} catch (error) {
  const e = error instanceof Error ? error : new Error(String(error));
  try { await send({kind:'event',event:{type:'process-crash',error:{name:e.name,message:e.message,stack:e.stack}}}); }
  finally { process.exit(1); }
}
