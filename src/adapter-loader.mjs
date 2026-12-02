// Runs in Node's isolated loader thread. Only exact, explicitly configured imports are redirected.
let mappings = Object.create(null);
export function initialize(data) { mappings = data.mappings; }
export function resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(mappings, specifier)) return { url: mappings[specifier], shortCircuit: true };
  return nextResolve(specifier, context);
}
