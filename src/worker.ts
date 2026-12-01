import { pathToFileURL } from 'node:url';
import { finish } from './index.js';
try {
  await import(pathToFileURL(process.argv[2]).href);
  const events = await finish(Number(process.argv[3]));
  process.send?.({ events }, () => process.exit(0));
} catch (error) {
  const e = error instanceof Error ? error : new Error(String(error));
  process.send?.({ events: [{ type: 'process-crash', error: { name: e.name, message: e.message, stack: e.stack } }] }, () => process.exit(1));
}
