// The manual and the spawn block it holds quote facts that live elsewhere: the watcher's message (PING in terms.mjs),
// the standing approval policy (approvals.md), and, per skill, its roles and fields. The generator fills the block for
// each skill and `--skill` prints the whole manual, so both renders go through fill(). A placeholder either render
// cannot fill throws here rather than reaching an agent as `{{…}}`.
const PLACEHOLDER = /\{\{([a-z_]+)\}\}/g;
const BRACES = /\{\{[^}]*\}\}/g;

/** Replaces every `{{name}}` with `values[name]`; a name with no value is a fault, not text to pass through. */
export function fill(text, values) {
  const out = text.replace(PLACEHOLDER, (all, k) => (Object.hasOwn(values, k) ? String(values[k]) : all));
  // Anything still brace-shaped is unrendered, whatever its name: {{max_depth}} would otherwise ship to 16 skills.
  const left = [...out.matchAll(BRACES)].map((m) => m[0]);
  if (left.length > 0) throw new Error(`${left[0]} has no value … pass it to fill() in port/manual.mjs`);
  return out;
}
