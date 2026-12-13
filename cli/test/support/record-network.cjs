// Preloaded with `node --require` by the check's network tests (unit and
// packed end-to-end): records every DNS lookup, TCP/TLS connect and UDP send
// the process attempts, and every module it resolves, as JSON lines in the
// file AGENTRAIL_NETWORK_LOG names. Nothing is blocked, so a request the
// check should not make shows up in the log instead of failing silently.
'use strict';
const { appendFileSync } = require('node:fs');
const dgram = require('node:dgram');
const dns = require('node:dns');
const net = require('node:net');
const nodeModule = require('node:module');

const logFile = process.env.AGENTRAIL_NETWORK_LOG;
if (!logFile) throw new Error('AGENTRAIL_NETWORK_LOG is not set');
const record = (entry) => appendFileSync(logFile, `${JSON.stringify(entry)}\n`);

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const [first, second] = args;
  const options =
    typeof first === 'object' && first !== null && !Array.isArray(first)
      ? first
      : Array.isArray(first)
        ? first[0]
        : {
            port: first,
            host: typeof second === 'string' ? second : undefined,
          };
  record({
    type: 'connect',
    host: options.host ?? (options.path ? undefined : 'localhost'),
    port: options.port === undefined ? undefined : Number(options.port),
    path: options.path,
  });
  return originalConnect.apply(this, args);
};

for (const name of [
  'lookup',
  'lookupService',
  'resolve',
  'resolve4',
  'resolve6',
  'resolveAny',
  'resolveCname',
  'resolveMx',
  'resolveNs',
  'resolveSrv',
  'resolveTxt',
]) {
  for (const [target, label] of [
    [dns, 'dns'],
    [dns.promises, 'dns/promises'],
    [dns.Resolver.prototype, 'Resolver'],
    [dns.promises.Resolver.prototype, 'promises.Resolver'],
  ]) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    target[name] = function recorded(...args) {
      record({ type: 'dns', api: `${label}.${name}`, name: args[0] });
      return original.apply(this, args);
    };
  }
}

const originalSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function send(...args) {
  record({ type: 'udp' });
  return originalSend.apply(this, args);
};
const originalUdpConnect = dgram.Socket.prototype.connect;
dgram.Socket.prototype.connect = function connect(port, address, ...rest) {
  record({ type: 'udp-connect', host: address, port });
  return originalUdpConnect.call(this, port, address, ...rest);
};

// ESM imports of node:dns and friends read the patched functions too.
nodeModule.syncBuiltinESMExports();

nodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    record({ type: 'module', specifier, url: resolved.url });
    return resolved;
  },
});
