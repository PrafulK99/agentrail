import { parameterSchema } from '../agent-interfaces/schema.js';
import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import { document, metadata } from '../api-auth/metadata.js';
import { object, verdict, publicUrl } from './common.js';
import { ucpProfileValid } from './ucp-schema.js';
import { publicKeyReason } from './web-bot-auth.js';
export function ucpReferences(value: unknown): string[] {
  if (!object(value) || !object(value.ucp)) return [];
  const refs: string[] = [];
  for (const registry of ['services', 'payment_handlers', 'capabilities']) {
    const r = value.ucp[registry];
    if (object(r))
      for (const entries of Object.values(r))
        if (Array.isArray(entries))
          for (const entry of entries)
            if (object(entry))
              for (const key of ['spec', 'schema'])
                if (publicUrl(entry[key])) refs.push(entry[key]);
  }
  if (object(value.ucp.supported_versions))
    for (const url of Object.values(value.ucp.supported_versions))
      if (publicUrl(url)) refs.push(url);
  return [...new Set(refs)];
}
export function inspectUcp(o: Observation, b: CaptureBundle) {
  if (o.state === 'missing')
    return verdict(
      o,
      metadata(o)?.advertised ? 'ucp.invalid_advertised_profile' : 'absent',
    );
  const d = document(o);
  if (d.reason) return verdict(o, d.reason);
  if (!object(d.value) || !object(d.value.ucp))
    return verdict(o, 'ucp.invalid_profile');
  if (typeof d.value.ucp.version !== 'string')
    return verdict(o, 'ucp.invalid_version');
  if (d.value.ucp.version !== '2026-08-25')
    return verdict(o, 'ucp.unsupported_version');
  if (!ucpProfileValid(d.value)) return verdict(o, 'ucp.invalid_profile');
  if (Array.isArray(d.value.keys))
    for (const key of d.value.keys) {
      const reason = publicKeyReason(key, b.referenceTime, true);
      if (reason) return verdict(o, reason);
    }
  if (object(d.value.ucp.supported_versions)) {
    for (const [version, url] of Object.entries(
      d.value.ucp.supported_versions,
    )) {
      if (version >= '2026-08-25' || !publicUrl(url))
        return verdict(o, 'ucp.invalid_supported_version');
    }
  }
  const schemaUrls = new Set<string>();
  for (const registry of ['capabilities', 'services', 'payment_handlers']) {
    const entries = d.value.ucp[registry];
    if (object(entries))
      for (const list of Object.values(entries))
        if (Array.isArray(list))
          for (const entry of list)
            if (object(entry)) {
              for (const k of ['spec', 'schema'])
                if (entry[k] !== undefined && !publicUrl(entry[k]))
                  return verdict(o, 'ucp.unsupported_reference_scheme');
              if (typeof entry.schema === 'string')
                schemaUrls.add(entry.schema);
            }
  }
  for (const url of ucpReferences(d.value)) {
    const ref = b.observations.find(
      (r) =>
        r.requestedUrl === url &&
        metadata(r)?.operation === 'commerce.reference' &&
        metadata(r)?.sourceObservationId === o.id,
    );
    if (!ref) return verdict(o, 'ucp.reference_unobserved');
    if (ref.state === 'missing') return verdict(o, 'ucp.invalid_reference');
    if (
      ref.state !== 'complete' ||
      (ref.response.status ?? 0) < 200 ||
      (ref.response.status ?? 0) >= 300
    )
      return verdict(o, 'ucp.reference_unavailable');
    if (schemaUrls.has(url)) {
      const schema = document(ref);
      const reason = schema.reason ?? parameterSchema(schema.value);
      if (reason) return verdict(o, 'ucp.' + reason);
    }
    if (object(d.value.ucp.supported_versions)) {
      const prior = Object.entries(d.value.ucp.supported_versions).find(
        ([, u]) => u === url,
      );
      if (prior) {
        const profile = document(ref);
        if (profile.reason) return verdict(o, profile.reason);
        if (
          !object(profile.value) ||
          !object(profile.value.ucp) ||
          profile.value.ucp.version !== prior[0]
        )
          return verdict(o, 'ucp.profile_version_mismatch');
        return verdict(o, 'ucp.previous_profile_version_unsupported');
      }
    }
  }
  return verdict(o, null);
}

/** The UCP capability an agent buys through. */
export const UCP_CHECKOUT_CAPABILITY = 'dev.ucp.shopping.checkout';

/** Whether a value holds the string `link` anywhere, a URL field aside. */
function namesLink(value: unknown): boolean {
  if (typeof value === 'string') return value.toLowerCase() === 'link';
  if (Array.isArray(value)) return value.some(namesLink);
  if (!object(value)) return false;
  return Object.entries(value).some(
    ([k, v]) => k !== 'spec' && k !== 'schema' && namesLink(v),
  );
}

/**
 * The wallets a UCP profile's payment handlers declare that an agent can
 * pay with: Shop Pay (`dev.shopify.shop_pay`), Google Pay (`com.google.pay`),
 * and Stripe's `com.stripe.payments` when it offers the `link` instrument.
 * Where Stripe's handler names its instruments is not published, so any
 * `link` value in the handler's entry counts.
 */
export function ucpWallets(value: unknown): string[] {
  if (!object(value) || !object(value.ucp)) return [];
  const handlers = value.ucp.payment_handlers;
  if (!object(handlers)) return [];
  const declared = (key: string) => {
    const entries = handlers[key];
    return Array.isArray(entries) ? entries.filter(object) : [];
  };
  return [
    declared('dev.shopify.shop_pay').length ? 'dev.shopify.shop_pay' : null,
    declared('com.google.pay').length ? 'com.google.pay' : null,
    declared('com.stripe.payments').some(namesLink)
      ? 'com.stripe.payments (link)'
      : null,
  ].filter((w): w is string => w !== null);
}

/**
 * Where an agent reaches a UCP profile's checkout: whether it declares the
 * checkout capability, and the endpoints of the services it declares over
 * REST and over MCP. An embedded service runs inside the merchant's page and
 * is no endpoint an agent calls.
 */
export function ucpCheckout(value: unknown): {
  readonly checkout: boolean;
  readonly rest: readonly string[];
  readonly mcp: readonly string[];
} {
  if (!object(value) || !object(value.ucp))
    return { checkout: false, rest: [], mcp: [] };
  const caps = value.ucp.capabilities;
  const services = value.ucp.services;
  const entries = (object(services) ? Object.values(services) : [])
    .flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
    .filter(object);
  const endpoints = (transport: string) => [
    ...new Set(
      entries.flatMap((e) =>
        e.transport === transport && publicUrl(e.endpoint) ? [e.endpoint] : [],
      ),
    ),
  ];
  return {
    checkout: object(caps) && Object.hasOwn(caps, UCP_CHECKOUT_CAPABILITY),
    rest: endpoints('rest'),
    mcp: endpoints('mcp'),
  };
}
