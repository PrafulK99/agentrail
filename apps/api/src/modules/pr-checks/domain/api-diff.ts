/**
 * What a TypeScript package exports, and what changed between two builds: read
 * from each build's type declarations with the TypeScript compiler, in
 * memory, with no model call. Every exported value, class member and type,
 * with its declaration as text; a name whose text differs is changed.
 *
 * Measured on mailer-node #1193: `Domains.forge` and `Forge.enable` added,
 * `Domains.verify(id, requestOptions?: RequestOptions)` changed to
 * `verify(id, options?: VerifyDomainsOptions)`.
 */
import ts from 'typescript';

export type ApiNameKind =
  'class' | 'method' | 'property' | 'function' | 'value' | 'type';

export interface ApiEntry {
  /** `Domains.verify`; a top-level export by its own name. */
  readonly name: string;
  readonly kind: ApiNameKind;
  /** The declaration as written, whitespace runs made one space. */
  readonly signature: string;
  /** How an agent reaches it from the package's object: `mailer.domains.verify`. */
  readonly paths: readonly string[];
}

export interface ApiDiffEntry {
  readonly name: string;
  readonly kind: ApiNameKind;
  readonly paths: string[];
  readonly before: string | null;
  readonly after: string | null;
}

export interface ApiDiff {
  readonly added: ApiDiffEntry[];
  readonly removed: ApiDiffEntry[];
  readonly changed: ApiDiffEntry[];
}

/** The declarations file `package.json` names: `types`, `typings`, or `exports["."]`'s. */
export function typesEntryOf(
  packageJson: Record<string, unknown>,
): string | null {
  const direct = packageJson.types ?? packageJson.typings;
  if (typeof direct === 'string') return normalised(direct);
  const exportsField = packageJson.exports;
  const root =
    typeof exportsField === 'object' && exportsField !== null
      ? (exportsField as Record<string, unknown>)['.']
      : undefined;
  const found = typesIn(root);
  return found === null ? null : normalised(found);
}

/** The first `types` condition in a conditional export, depth first. */
function typesIn(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.types === 'string') return record.types;
  for (const nested of Object.values(record)) {
    const found = typesIn(nested);
    if (found !== null) return found;
  }
  return null;
}

function normalised(path: string): string {
  return path.replace(/^\.\//, '');
}

const oneSpace = (text: string) => text.replace(/\s+/gu, ' ').trim();

function lowerFirst(name: string): string {
  return `${name.charAt(0).toLowerCase()}${name.slice(1)}`;
}

/**
 * Every exported name of the package whose declarations are `entry` among
 * `files` (paths inside the package). Imports between its own files are
 * followed; another package's types are left unresolved, which leaves the
 * text of a declaration that names them as written.
 */
export function readApi(
  files: ReadonlyMap<string, Buffer>,
  entry: string,
): ApiEntry[] {
  const root = '/package/';
  const text = (path: string) =>
    path.startsWith(root)
      ? files.get(path.slice(root.length))?.toString('utf8')
      : undefined;
  const options: ts.CompilerOptions = {
    noEmit: true,
    noResolve: false,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (path) => text(path) !== undefined,
    readFile: (path) => text(path),
    directoryExists: (path) => path === '/package' || path.startsWith(root),
    getSourceFile: (path, languageVersion) => {
      const source = text(path);
      return source === undefined
        ? undefined
        : ts.createSourceFile(path, source, languageVersion, true);
    },
    getDefaultLibFileName: () => '/lib.d.ts',
    getCurrentDirectory: () => '/package',
    writeFile: () => undefined,
  };
  const program = ts.createProgram([`${root}${entry}`], options, host);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(`${root}${entry}`);
  const module =
    source === undefined ? undefined : checker.getSymbolAtLocation(source);
  if (module === undefined) return [];

  const resolve = (symbol: ts.Symbol) =>
    symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const declarationText = (symbol: ts.Symbol) =>
    oneSpace(
      (symbol.declarations ?? [])
        .map((declaration) => declaration.getText())
        .join('\n'),
    );

  const entries: {
    name: string;
    kind: ApiNameKind;
    signature: string;
    paths: string[];
  }[] = [];
  const add = (
    name: string,
    kind: ApiNameKind,
    signature: string,
    path: string | null,
  ) => {
    const found = entries.find((one) => one.name === name);
    if (found === undefined)
      entries.push({
        name,
        kind,
        signature,
        paths: path === null ? [] : [path],
      });
    else if (path !== null && !found.paths.includes(path))
      found.paths.push(path);
  };

  /**
   * A class and every class its properties hold, by the property's own
   * type: `Mailer.domains: Domains` reaches `Domains`, exported or not, and
   * `mailer.domains.verify` is how an agent writes its member.
   */
  /**
   * The name an agent imports a class by: its export name
   * (`export { Client as PublicClient }` is `PublicClient`), or, for a class
   * reached only through another's property, its own.
   */
  const exportNames = new Map<ts.Symbol, string>();
  const nameOf = (symbol: ts.Symbol) => exportNames.get(symbol) ?? symbol.name;

  const walkClass = (
    symbol: ts.Symbol,
    path: string,
    seen: ReadonlySet<ts.Symbol>,
  ) => {
    add(nameOf(symbol), 'class', classHeader(symbol, nameOf(symbol)), null);
    for (const member of symbol.members?.values() ?? []) {
      const declaration = member.declarations?.[0];
      if (
        declaration === undefined ||
        member.name === '__constructor' ||
        isPrivate(declaration)
      )
        continue;
      const method = Boolean(member.flags & ts.SymbolFlags.Method);
      const memberPath = `${path}.${member.name}`;
      add(
        `${nameOf(symbol)}.${member.name}`,
        method ? 'method' : 'property',
        declarationText(member),
        memberPath,
      );
      if (method) continue;
      const held = checker
        .getTypeOfSymbolAtLocation(member, declaration)
        .getSymbol();
      if (
        held !== undefined &&
        held.flags & ts.SymbolFlags.Class &&
        !seen.has(held)
      )
        walkClass(held, memberPath, new Set([...seen, held]));
    }
    // Static members live on the constructor side (`symbol.exports`), and an
    // agent calls them on the class itself: `Client.create(…)`.
    for (const member of symbol.exports?.values() ?? []) {
      const declaration = member.declarations?.[0];
      if (
        declaration === undefined ||
        member.name === 'prototype' ||
        isPrivate(declaration)
      )
        continue;
      const name = `${nameOf(symbol)}.${member.name}`;
      add(
        name,
        member.flags & ts.SymbolFlags.Method ? 'method' : 'property',
        declarationText(member),
        name,
      );
    }
  };

  const exportedClasses: ts.Symbol[] = [];
  for (const exported of checker.getExportsOfModule(module)) {
    const symbol = resolve(exported);
    const name = exported.name;
    if (symbol.flags & ts.SymbolFlags.Class) {
      if (!exportNames.has(symbol)) exportNames.set(symbol, name);
      exportedClasses.push(symbol);
    } else if (symbol.flags & ts.SymbolFlags.Function)
      add(name, 'function', declarationText(symbol), name);
    else if (
      symbol.flags &
      (ts.SymbolFlags.Interface |
        ts.SymbolFlags.TypeAlias |
        ts.SymbolFlags.Enum)
    )
      add(name, 'type', declarationText(symbol), null);
    else if (symbol.flags & ts.SymbolFlags.Variable)
      add(name, 'value', declarationText(symbol), name);
  }
  // An exported class no other exported class holds is where an agent
  // starts: `new Mailer()`, written `mailer`.
  const heldByAnother = new Set(
    exportedClasses.flatMap((owner) =>
      [...(owner.members?.values() ?? [])].flatMap((member) => {
        const declaration = member.declarations?.[0];
        if (declaration === undefined || member.flags & ts.SymbolFlags.Method)
          return [];
        const held = checker
          .getTypeOfSymbolAtLocation(member, declaration)
          .getSymbol();
        return held === undefined || held === owner ? [] : [held];
      }),
    ),
  );
  for (const symbol of exportedClasses)
    if (!heldByAnother.has(symbol))
      walkClass(symbol, lowerFirst(nameOf(symbol)), new Set([symbol]));
  for (const symbol of exportedClasses)
    if (
      heldByAnother.has(symbol) &&
      !entries.some((one) => one.name === nameOf(symbol))
    )
      walkClass(symbol, lowerFirst(nameOf(symbol)), new Set([symbol]));

  return entries;
}

/** `declare class Domains extends Base` without its body. */
function classHeader(symbol: ts.Symbol, name: string): string {
  const declaration = symbol.declarations?.find(ts.isClassDeclaration);
  if (declaration === undefined) return name;
  const heritage = (declaration.heritageClauses ?? [])
    .map((clause) => clause.getText())
    .join(' ');
  // Its public constructors: a new required argument breaks every
  // `new Mailer(key)` an agent wrote.
  const constructors = declaration.members
    .filter(ts.isConstructorDeclaration)
    .filter((constructor) => !isPrivate(constructor))
    .map((constructor) => constructor.getText());
  return oneSpace([`class ${name} ${heritage}`, ...constructors].join(' '));
}

function isPrivate(declaration: ts.Declaration): boolean {
  const modifiers = ts.canHaveModifiers(declaration)
    ? ts.getModifiers(declaration)
    : undefined;
  return (
    (modifiers ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword,
    ) ||
    (ts.isPropertyDeclaration(declaration) &&
      ts.isPrivateIdentifier(declaration.name))
  );
}

/** Added, removed and changed names between the base build's API and the PR build's. */
export function diffApi(
  base: readonly ApiEntry[],
  pr: readonly ApiEntry[],
): ApiDiff {
  const before = new Map(base.map((one) => [one.name, one]));
  const after = new Map(pr.map((one) => [one.name, one]));
  const entry = (
    known: ApiEntry,
    a: ApiEntry | undefined,
    b: ApiEntry | undefined,
  ): ApiDiffEntry => ({
    name: known.name,
    kind: known.kind,
    paths: [...new Set([...(a?.paths ?? []), ...(b?.paths ?? [])])],
    before: a?.signature ?? null,
    after: b?.signature ?? null,
  });
  const byName = (x: ApiDiffEntry, y: ApiDiffEntry) =>
    x.name.localeCompare(y.name);
  return {
    added: pr
      .filter((one) => !before.has(one.name))
      .map((one) => entry(one, undefined, one))
      .sort(byName),
    removed: base
      .filter((one) => !after.has(one.name))
      .map((one) => entry(one, one, undefined))
      .sort(byName),
    changed: pr
      .flatMap((one) => {
        const old = before.get(one.name);
        return old !== undefined && old.signature !== one.signature
          ? [entry(one, old, one)]
          : [];
      })
      .sort(byName),
  };
}
