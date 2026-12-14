# Third-party material in Agentrail Core

The [Apache License](../LICENSE) covers Agentrail Core. The components below
have separate terms. The [root notice](../NOTICE) identifies the upstream
specifications, UI components, revisions, licenses and local changes.

## What ships

- **CLI** — The npm archive carries `LICENSE`, `NOTICE` and `LICENSES/`.
  Its external dependencies are installed separately. Run `pnpm verify:notice`
  and `pnpm e2e:packed` before publishing.
- **API** — The [OTLP descriptor](../apps/api/src/adapters/otlp/protocol-source.md)
  is generated from OpenTelemetry definitions. The standalone simulation
  view includes its bundled dependency notices in the HTML element with
  ID `third-party-licenses`. The runtime packager copies external packages
  whole. Keep the MPL-2.0 source and license for `pip-requirements-js` with
  its compiled code. Both are in that package's directory under
  `/opt/agentrail/api/.packages/` in the self-hosted image. The image build also
  downloads DB-IP City Lite and DB-IP ASN Lite (CC-BY-4.0,
  [LICENSES/CC-BY-4.0.txt](../LICENSES/CC-BY-4.0.txt)) alongside their
  generated `dbip-*-license.txt` files in `apps/api/dist/data/`, and copies
  [apps/api/LICENSE-semaphore.txt](../apps/api/LICENSE-semaphore.txt) for
  `semaphore@1.1.0` (MIT).
- **Web** — The production build serves [icon credits](../apps/web/public/agents/NOTICE.md),
  the Outfit and Chakra Petch font licenses, and installed production
  dependency notices at `/third-party-notices.txt`. Include the generated
  public directory when distributing a standalone build. The inventory
  includes dependencies that may have been removed during bundling. The
  shared UI components from shadcn/ui and affectUI's free (MIT) items are
  attributed in the root notice. The GPL-3.0 and LGPL-3.0 texts in
  `apps/web/scripts/licenses/` accompany the `@img/sharp-libvips-*`
  binaries only.
- **Browser** — The [Kernel port](../apps/simulation-runner/images/browser/NOTICE)
  includes the Apache license and modification notice in
  `/usr/local/share/doc/argus-browser/`.

## Before redistributing images

Inspect the final image for each target platform. The web report lists
upstream references for packages without a standalone license file. Obtain
any missing required copyright and permission notices for shipped code.
For example, the API's `http-mitm-proxy` dependency uses `semaphore@1.1.0`,
whose README identifies MIT while its manifest omits the license (license text
copied at [apps/api/LICENSE-semaphore.txt](../apps/api/LICENSE-semaphore.txt)).

Check the native libraries included with Sharp against the platform-specific
`@img/sharp-libvips-*` README. Include applicable license texts, source
access and replacement instructions for the shipped versions. Check base
images and operating system packages separately. Review the terms of Redis
and each vendor CLI before mirroring or publishing images that include them.
The Compose file and installation recipes do not grant redistribution rights.
