/**
 * One scoring reads the same response many times: a file is recorded once
 * for each page that pointed at it, and every page check reads the same page.
 * Parsing is what costs (measured 2026-10-05 on vercel.com: its 2.5 MB
 * auth.md was parsed 9 times, 30 of a 38 s scoring). So while one evaluation
 * runs, each parser keeps what it has already read; when the evaluation ends
 * everything is let go, so a process that scores scan after scan keeps none of
 * them. Outside an evaluation (the collector) nothing is kept.
 *
 * Sharing a result is safe only because no caller changes one: the parsers
 * return read-only shapes.
 */
let evaluating = false;
const forget: (() => void)[] = [];

export function duringEvaluation<T>(run: () => T): T {
  if (evaluating) return run();
  evaluating = true;
  try {
    return run();
  } finally {
    evaluating = false;
    for (const clear of forget) clear();
  }
}

/** `parse`, reading each text once per evaluation for the same arguments. */
export function parsedOnce<T extends object, Rest extends readonly string[]>(
  parse: (text: string, ...rest: Rest) => T,
): (text: string, ...rest: Rest) => T {
  const kept = new Map<string, Map<string, T>>();
  forget.push(() => kept.clear());
  return (text, ...rest) => {
    if (!evaluating) return parse(text, ...rest);
    const context = rest.join('\n');
    let byText = kept.get(context);
    if (!byText) {
      byText = new Map();
      kept.set(context, byText);
    }
    const known = byText.get(text);
    if (known) return known;
    const value = parse(text, ...rest);
    byText.set(text, value);
    return value;
  };
}
