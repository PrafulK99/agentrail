# Engine fixtures

Every file here is hand-written: capture-bundle envelopes for `example.com`
(and reserved `.example` hosts), dated 2026-09-10, using the
pinned source profiles in `src/specifications/lock.json`. None is a capture
of a real site, and none holds provider-live or customer data, credentials or
transactions. They carry the current wire names (`x-agentrail-*` coverage
notes, `agentrail-dns:v1:` and the `agentrail-cft-*` browser profile), as a
capture made now does.

`manifest.json` is the release catalogue's evidence table:
for each of the 28 check families, a valid, invalid, missing, blocked and
unsupported case, each naming the fixture it starts from, the change made to
it (state, status, body, headers or payload) and the finding or assertion it
must produce. `test/catalog-completeness.test.ts` runs it. "Missing" is
scenario-specific: an advertised file that answers 404 is a defect, ordinary
optional absence is excluded, and missing runtime or discovery proof is
unverified. DNS-AID's valid standard-wire fixture stays unverified for its
draft-specific semantics.

`discovery-commerce/valid-acp.json` serves the pinned official 2026-01-30 ACP
OpenAPI as a synthetic public response; its Apache-2.0 notice and source
provenance are kept with the lock.

Captures of real sites, and the tests that read them, are kept outside this
package, in the hosted product's private regression suite. Add a fixture here
only when it is hand-written for example.com and keeps this folder under
500 KB.
