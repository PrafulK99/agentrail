import type { Observation } from '@agentrail/readiness-contracts';
import { fields, verdict } from './common.js';
import { assertion, body, successful } from '../foundations/http.js';
export function inspectContentSignals(o: Observation) {
  const declarations = fields(o, 'content-signal');
  if (new URL(o.finalUrl).pathname === '/robots.txt' && successful(o)) {
    const text = body(o);
    if (text.length > 5242880)
      return verdict(o, 'content_signals.parser_limit');
    if (
      /^\s*Content-Signal\s*:/im.test(text) &&
      /^\s*User-agent\s*:\s*(?!\*(?:\s|$))\S+/im.test(text)
    )
      return verdict(o, 'content_signals.scoped_policy_unsupported');
    // Comments explain the policy but never declare a machine preference.
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*Content-Signal\s*:\s*([^#]*)/i.exec(line);
      if (match) declarations.push(match[1] ?? '');
    }
  }
  if (!declarations.length) return verdict(o, 'absent');
  const values = new Map<string, string>();
  for (const d of declarations)
    for (const item of d.split(',')) {
      const m = /^\s*([a-z][a-z-]*)\s*=\s*(yes|no)\s*$/.exec(item);
      if (!m) return verdict(o, 'content_signals.invalid_declaration');
      if (!['search', 'ai-input', 'ai-train'].includes(m[1] ?? ''))
        return verdict(o, 'content_signals.unsupported_usage');
      if (values.has(m[1] ?? '') && values.get(m[1] ?? '') !== m[2])
        return verdict(o, 'content_signals.conflict');
      values.set(m[1] ?? '', m[2] ?? '');
    }
  const base = verdict(o, null);
  if (base[0]?.outcome !== 'pass') return base;
  return [...values].map(([name, value]) =>
    assertion(name, 'pass', 'content_signals.' + name + '.' + value, [o]),
  );
}
