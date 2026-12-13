import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

// Argus's own lint rules. Each one turns a correction that kept coming back
// into a check; the prose they replace points here.

// A value a caller cannot tell apart from "nothing there".
function isEmptyValue(node) {
  if (node === null) return true; // bare `return;`
  switch (node.type) {
    case 'Literal':
      return (
        node.value === null ||
        node.value === false ||
        node.value === 0 ||
        node.value === ''
      );
    case 'Identifier':
      return node.name === 'undefined';
    case 'UnaryExpression':
      return node.operator === 'void';
    case 'ArrayExpression':
      return node.elements.length === 0;
    case 'ObjectExpression':
      return node.properties.length === 0;
    default:
      return false;
  }
}

// True when a block does nothing with the failure: it is empty, or its only
// statement returns an empty value.
function dropsFailure(block) {
  const statements = block.body;
  if (statements.length === 0) return true;
  return (
    statements.length === 1 &&
    statements[0].type === 'ReturnStatement' &&
    isEmptyValue(statements[0].argument)
  );
}

const noSwallowedErrors = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow a catch that drops the error.',
    },
    messages: {
      catch:
        'This catch drops the error: the code carries on as if the call worked. Handle the specific error by name, or let it throw.',
      promiseCatch:
        'This .catch drops the rejection: the code carries on as if the call worked. Handle the specific error by name, or let it reject.',
    },
    schema: [],
  },
  create(context) {
    return {
      CatchClause(node) {
        if (dropsFailure(node.body))
          context.report({ node, messageId: 'catch' });
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== 'MemberExpression' ||
          callee.property.type !== 'Identifier' ||
          callee.property.name !== 'catch'
        ) {
          return;
        }
        const handler = node.arguments[0];
        if (
          handler?.type !== 'ArrowFunctionExpression' &&
          handler?.type !== 'FunctionExpression'
        ) {
          return;
        }
        const drops =
          handler.body.type === 'BlockStatement'
            ? dropsFailure(handler.body)
            : isEmptyValue(handler.body);
        if (drops) context.report({ node, messageId: 'promiseCatch' });
      },
    };
  },
};

// True when an identifier named `name` is read anywhere under `node`.
function reads(node, name) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'Identifier') return node.name === name;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    // `x.error` and `{ error: 1 }` name a property, not the binding.
    if (
      key === (node.type === 'MemberExpression' ? 'property' : 'key') &&
      !node.computed &&
      (node.type === 'MemberExpression' || node.type === 'Property')
    )
      continue;
    const children = Array.isArray(value) ? value : [value];
    if (children.some((child) => reads(child, name))) return true;
  }
  return false;
}

// A catch that never looks at what it caught treats every failure alike: the
// one it was written for, and a bug in the code it wraps.
const noUnexaminedCatch = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow a catch that never examines its error.',
    },
    messages: {
      catch:
        'This catch never looks at the error, so every failure takes the same path, a bug included. Name the error it expects (instanceof, its code) and rethrow the rest.',
      promiseCatch:
        'This .catch never looks at the rejection, so every failure takes the same path, a bug included. Name the error it expects and rethrow the rest.',
    },
    schema: [],
  },
  create(context) {
    const examines = (param, body) =>
      param?.type === 'Identifier' && reads(body, param.name);
    return {
      CatchClause(node) {
        if (!examines(node.param, node.body))
          context.report({ node, messageId: 'catch' });
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== 'MemberExpression' ||
          callee.property.type !== 'Identifier' ||
          callee.property.name !== 'catch'
        )
          return;
        const handler = node.arguments[0];
        if (
          (handler?.type === 'ArrowFunctionExpression' ||
            handler?.type === 'FunctionExpression') &&
          !examines(handler.params[0], handler.body)
        )
          context.report({ node, messageId: 'promiseCatch' });
      },
    };
  },
};

// A plain Error says only what its message says: logs and Sentry cannot tell
// one failure from another by it, and the API's error handler cannot tell an
// answer the client is meant to get from a failure of ours.
const PLAIN_ERRORS = new Set(['Error', 'TypeError', 'RangeError']);

const noPlainError = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow constructing a plain Error.',
    },
    messages: {
      plain:
        'A plain {{name}} cannot be told apart from any other failure. Construct a named class: one with a status only when the client is meant to get this answer, otherwise a class of its own with no status.',
      handlerOnly:
        '{{name}} is the error handler’s answer for a failure it does not recognise. Throw a named class with no status; the handler answers it as {{name}}.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          handlerOnly: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const handlerOnly = new Set(context.options[0]?.handlerOnly ?? []);
    const check = (node) => {
      if (node.callee.type !== 'Identifier') return;
      const { name } = node.callee;
      if (PLAIN_ERRORS.has(name)) {
        context.report({ node, messageId: 'plain', data: { name } });
      } else if (node.type === 'NewExpression' && handlerOnly.has(name)) {
        context.report({ node, messageId: 'handlerOnly', data: { name } });
      }
    };
    return { NewExpression: check, CallExpression: check };
  },
};

// Words a person reading an error never uses: the system's insides. A message
// names what they see on screen instead.
const INTERNAL_TERMS =
  /\b(argus|postgres(?:ql)?|sql|database|constraint|workos|provider|external-auth|upstream|lease|replay|projection|nonterminal|invariant|idempotency|reservation|executor|persisted|canonical|unclaimed|payload|null|undefined|scope)\b/i;

function inheritsFrom(type, name) {
  const seen = new Set();
  const pending = [type];
  while (pending.length > 0) {
    const next = pending.pop();
    if (!next || seen.has(next)) continue;
    seen.add(next);
    if (next.getSymbol()?.getName() === name) return true;
    pending.push(...(next.getBaseTypes?.() ?? []));
  }
  return false;
}

// The text a message argument is known to hold: a string, a template's fixed
// parts, or a constant's literal type. Text built at runtime is not checked.
function messageParts(node, services, checker) {
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return { start: node.value, end: node.value, parts: [node.value] };
  }
  if (node.type === 'TemplateLiteral') {
    const parts = node.quasis.map((quasi) => quasi.value.cooked ?? '');
    return { start: parts[0], end: parts.at(-1), parts };
  }
  if (node.type === 'Identifier') {
    const type = checker.getTypeAtLocation(
      services.esTreeNodeToTSNodeMap.get(node),
    );
    if (type.isStringLiteral()) {
      return { start: type.value, end: type.value, parts: [type.value] };
    }
  }
  return null;
}

const errorMessage = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require an ApplicationError message a person can read.',
    },
    messages: {
      sentence:
        'An error message is a sentence: start with a capital letter and end with ".", "?" or "!". It is what the client reads.',
      internal:
        '"{{term}}" is a word from inside the system. Say what happened and what to do next in the words the person sees on screen.',
    },
    schema: [],
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    const checker = services.program.getTypeChecker();
    // The argument a constructor's `message` parameter receives.
    const messageArgument = (node) => {
      const signature = checker.getResolvedSignature(
        services.esTreeNodeToTSNodeMap.get(node),
      );
      const index = signature?.parameters.findIndex(
        (parameter) => parameter.getName() === 'message',
      );
      return index === undefined || index < 0
        ? undefined
        : node.arguments[index];
    };
    const check = (argument) => {
      const message = argument && messageParts(argument, services, checker);
      if (!message) return;
      for (const part of message.parts) {
        const term = INTERNAL_TERMS.exec(part)?.[1];
        if (term) {
          context.report({
            node: argument,
            messageId: 'internal',
            data: { term },
          });
          return;
        }
      }
      if (
        (message.start !== '' && !/^[A-Z]/.test(message.start)) ||
        !/[.?!]$/.test(message.end)
      ) {
        context.report({ node: argument, messageId: 'sentence' });
      }
    };
    return {
      NewExpression(node) {
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(node),
        );
        if (inheritsFrom(type, 'ApplicationError'))
          check(messageArgument(node));
      },
      // A refusal class's own constructor passes its sentence to `super`.
      'CallExpression[callee.type="Super"]'(node) {
        const classNode = context.sourceCode
          .getAncestors(node)
          .findLast((ancestor) => ancestor.type === 'ClassDeclaration');
        if (!classNode?.id) return;
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(classNode.id),
        );
        if (inheritsFrom(type, 'ApplicationError'))
          check(messageArgument(node));
      },
    };
  },
};

const VERSIONED = /(V[0-9]+|_v[0-9]+)$/;

const noVersionSuffix = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow a version in a declared name. See AGENTS.md.',
    },
    messages: {
      versioned:
        '`{{name}}` carries a version. A version stays only where old and new must coexist: stored data read back later, a signed token, or an API route external clients call. Otherwise use the plain name. See AGENTS.md.',
    },
    schema: [],
  },
  create(context) {
    const check = (id) => {
      if (id?.type === 'Identifier' && VERSIONED.test(id.name)) {
        context.report({
          node: id,
          messageId: 'versioned',
          data: { name: id.name },
        });
      }
    };
    return {
      FunctionDeclaration: (node) => check(node.id),
      ClassDeclaration: (node) => check(node.id),
      VariableDeclarator: (node) => check(node.id),
      TSInterfaceDeclaration: (node) => check(node.id),
      TSTypeAliasDeclaration: (node) => check(node.id),
      TSEnumDeclaration: (node) => check(node.id),
    };
  },
};

// A `toFixed` call: a number written to a fixed count of decimals.
function isToFixed(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.property.type === 'Identifier' &&
    node.callee.property.name === 'toFixed'
  );
}

// Money is written one way everywhere: formatUsd in @agentrail/contracts
// (the user, 2026-11-17: "$0.4499976" in the chat, "$0.3063" on a run, "$0.45"
// on its card).
const oneMoneyFormat = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow formatting money anywhere but formatUsd.',
    },
    messages: {
      money:
        'Write money with formatUsd from @agentrail/contracts, so every surface rounds it the same way ("$0.45", "$0.0042").',
    },
    schema: [],
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: 'money' });
    return {
      // new Intl.NumberFormat(..., { style: 'currency' }), toLocaleString(...)
      Property(node) {
        if (
          node.key.type === 'Identifier' &&
          node.key.name === 'style' &&
          node.value.type === 'Literal' &&
          node.value.value === 'currency'
        )
          report(node);
      },
      // A template literal writing a dollar sign, then a toFixed call.
      TemplateLiteral(node) {
        node.expressions.forEach((expression, index) => {
          if (
            node.quasis[index].value.cooked.endsWith('$') &&
            isToFixed(expression)
          )
            report(expression);
        });
      },
      // A dollar sign added to a toFixed call.
      BinaryExpression(node) {
        if (
          node.operator === '+' &&
          node.left.type === 'Literal' &&
          typeof node.left.value === 'string' &&
          node.left.value.endsWith('$') &&
          isToFixed(node.right)
        )
          report(node);
      },
    };
  },
};

// The names of the workspace packages one level under each of `parents`
// (`apps`, `packages`, ...) of `root`, and of a parent that is itself one
// (`cli`), read from their package.json files. The fence's lists come from
// here, so a package added to a workspace is known to it without an edit.
export function workspacePackageNames(root, parents) {
  const names = new Set();
  const read = (manifest) => {
    if (existsSync(manifest))
      names.add(JSON.parse(readFileSync(manifest, 'utf8')).name);
  };
  for (const parent of parents) {
    const directory = join(root, parent);
    if (!existsSync(directory)) continue;
    read(join(directory, 'package.json'));
    for (const entry of readdirSync(directory, { withFileTypes: true }))
      if (entry.isDirectory())
        read(join(directory, entry.name, 'package.json'));
  }
  return [...names].sort();
}

// `@scope/name/sub/path` → `@scope/name`.
const packageName = (specifier) => specifier.split('/').slice(0, 2).join('/');

// Core (everything under agentrail/) builds and runs without the hosted
// product: it imports nothing under cloud/, no Cloud workspace package, and
// no SDK of a service only the hosted product holds an account with. A rule
// of its own rather than `no-restricted-imports`, which a later block for the
// same files replaces (this config sets several for the API's modules).
//
// Options: `forbidden`, the specifiers refused (exact names; a trailing `/*`
// also refuses the scope's every package, and a name refuses its subpaths);
// `coreRoot`, the absolute agentrail/ directory whose files are checked (the
// rule decides by path, since a nested eslint.config.mjs reads `files`
// globs from its own directory); `cloudRoot`, the absolute cloud/ directory
// a relative import may not reach; `ownScope` and `ownPackages`, a scope
// (`@agentrail/`) whose every package Core imports must be one of its own
// (any other name in it is the hosted product's or a typo);
// `transitional`, per repository-relative file, the forbidden specifiers that
// one file may still import until the change named beside it in
// eslint.config.mjs removes the entry.
function matchesForbidden(specifier, forbidden) {
  return forbidden.find((pattern) => {
    if (pattern.endsWith('/*')) {
      return specifier.startsWith(pattern.slice(0, -1));
    }
    if (pattern.endsWith('*')) {
      // `@agentrail/cloud-*`: a name prefix.
      return specifier.startsWith(pattern.slice(0, -1));
    }
    return specifier === pattern || specifier.startsWith(`${pattern}/`);
  });
}

function moduleReferences(check) {
  const constStrings = new Map();
  const requireBindings = new Set(['require']);
  const isCreateRequireCall = (expr) =>
    expr?.type === 'CallExpression' &&
    ((expr.callee.type === 'Identifier' &&
      expr.callee.name === 'createRequire') ||
      (expr.callee.type === 'MemberExpression' &&
        !expr.callee.computed &&
        expr.callee.property.type === 'Identifier' &&
        expr.callee.property.name === 'createRequire'));
  const literal = (node) => {
    if (!node) return undefined;
    if (node.type === 'Literal' && typeof node.value === 'string')
      return node.value;
    if (node.type === 'TemplateLiteral') {
      let out = node.quasis[0].value.cooked ?? '';
      for (let i = 0; i < node.expressions.length; i += 1) {
        const part = literal(node.expressions[i]);
        if (typeof part !== 'string') return undefined;
        out += part + (node.quasis[i + 1].value.cooked ?? '');
      }
      return out;
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const left = literal(node.left);
      const right = literal(node.right);
      return typeof left === 'string' && typeof right === 'string'
        ? left + right
        : undefined;
    }
    if (node.type === 'Identifier' && constStrings.has(node.name))
      return constStrings.get(node.name);
    return undefined;
  };
  return {
    VariableDeclarator: (node) => {
      if (node.id.type !== 'Identifier' || !node.init) return;
      if (isCreateRequireCall(node.init)) {
        requireBindings.add(node.id.name);
        return;
      }
      if (
        node.parent?.type === 'VariableDeclaration' &&
        node.parent.kind === 'const'
      ) {
        const value = literal(node.init);
        if (typeof value === 'string') constStrings.set(node.id.name, value);
      }
    },
    ImportDeclaration: (node) => check(node.source, node.source.value),
    ExportNamedDeclaration: (node) =>
      node.source && check(node.source, node.source.value),
    ExportAllDeclaration: (node) => check(node.source, node.source.value),
    ImportExpression: (node) => check(node.source, literal(node.source)),
    TSImportType: (node) => {
      const argument = node.argument?.literal ?? node.source ?? node.argument;
      check(node, literal(argument));
    },
    TSExternalModuleReference: (node) =>
      check(node.expression, literal(node.expression)),
    CallExpression: (node) => {
      const { callee } = node;
      const isRequire =
        (callee.type === 'Identifier' && requireBindings.has(callee.name)) ||
        isCreateRequireCall(callee) ||
        (callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.object.type === 'Identifier' &&
          requireBindings.has(callee.object.name) &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'resolve');
      if (isRequire) check(node.arguments[0], literal(node.arguments[0]));
    },
  };
}

const coreImportFence = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow Core importing Cloud code or a Cloud-only SDK. See AGENTS.md.',
    },
    messages: {
      cloudPath:
        'Core cannot import code under cloud/ ({{specifier}}). Put what both need in a shared package.',
      forbidden:
        "Core cannot import {{specifier}}: it is the hosted product's ({{pattern}}). Take what Core needs through a port the hosted product implements.",
      unknownPackage:
        "Core cannot import {{specifier}}: no Core workspace package is named {{name}}. Core imports only its own {{scope}} packages; anything else in that scope is the hosted product's.",
    },
    schema: [
      {
        type: 'object',
        properties: {
          forbidden: { type: 'array', items: { type: 'string' } },
          coreRoot: { type: 'string' },
          cloudRoot: { type: 'string' },
          repositoryRoot: { type: 'string' },
          ownScope: { type: 'string' },
          ownPackages: { type: 'array', items: { type: 'string' } },
          transitional: {
            type: 'object',
            additionalProperties: { type: 'array', items: { type: 'string' } },
          },
        },
        required: ['forbidden', 'coreRoot', 'cloudRoot', 'repositoryRoot'],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const {
      forbidden,
      coreRoot,
      cloudRoot,
      repositoryRoot,
      ownScope,
      ownPackages = [],
      transitional = {},
    } = context.options[0];
    const own = new Set(ownPackages);
    if (!context.filename.startsWith(`${coreRoot}/`)) return {};
    const relative = context.filename.startsWith(`${repositoryRoot}/`)
      ? context.filename.slice(repositoryRoot.length + 1)
      : context.filename;
    const allowed = new Set(transitional[relative] ?? []);
    const directory = context.filename.slice(
      0,
      context.filename.lastIndexOf('/'),
    );
    const check = (node, specifier) => {
      if (typeof specifier !== 'string') return;
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        const segments = (
          specifier.startsWith('/') ? specifier : `${directory}/${specifier}`
        ).split('/');
        const resolved = [];
        for (const segment of segments) {
          if (segment === '..') resolved.pop();
          else if (segment !== '.' && segment !== '') resolved.push(segment);
        }
        const target = `/${resolved.join('/')}`;
        if (target === cloudRoot || target.startsWith(`${cloudRoot}/`))
          context.report({ node, messageId: 'cloudPath', data: { specifier } });
        return;
      }
      if (
        ownScope !== undefined &&
        specifier.startsWith(ownScope) &&
        !own.has(packageName(specifier)) &&
        !allowed.has(specifier)
      ) {
        context.report({
          node,
          messageId: 'unknownPackage',
          data: { specifier, name: packageName(specifier), scope: ownScope },
        });
        return;
      }
      const pattern = matchesForbidden(specifier, forbidden);
      if (pattern === undefined) return;
      if (allowed.has(specifier) || allowed.has(pattern)) return;
      context.report({
        node,
        messageId: 'forbidden',
        data: { specifier, pattern },
      });
    };
    return moduleReferences(check);
  },
};

export default {
  meta: { name: 'argus' },
  rules: {
    'no-swallowed-errors': noSwallowedErrors,
    'no-unexamined-catch': noUnexaminedCatch,
    'no-version-suffix': noVersionSuffix,
    'no-plain-error': noPlainError,
    'error-message': errorMessage,
    'one-money-format': oneMoneyFormat,
    'core-import-fence': coreImportFence,
  },
};
