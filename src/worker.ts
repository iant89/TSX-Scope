import { pathToFileURL } from 'node:url';
import { finish, setEventSink, type ExecutionEvent } from './index.js';

function send(message: object): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send || !process.connected) { reject(new Error('Parent IPC channel is unavailable')); return; }
    process.send(message, error => error ? reject(error) : resolve());
  });
}
setEventSink((event: ExecutionEvent) => send({kind:'event',event}));
try {
  await import(pathToFileURL(process.argv[2]).href);
  await finish(Number(process.argv[3]));
  await send({kind:'complete'});
  process.exit(0);
} catch (error) {
  const e = error instanceof Error ? error : new Error(String(error));
  try { await send({kind:'event',event:{type:'process-crash',error:{name:e.name,message:e.message,stack:e.stack}}}); }
  finally { process.exit(1); }
}
