# OTLP protocol descriptor

`protocol-schema.json` is generated from the official OpenTelemetry protobuf
definitions at tag `v1.9.0`:
https://github.com/open-telemetry/opentelemetry-proto/tree/v1.9.0

Copyright OpenTelemetry Authors, licensed under Apache-2.0:
https://github.com/open-telemetry/opentelemetry-proto/blob/v1.9.0/LICENSE

The inputs are `common/v1/common.proto`, `resource/v1/resource.proto`,
`trace/v1/trace.proto`, `logs/v1/logs.proto` and the trace/log collector service
definitions under `opentelemetry/proto/`. Load the two collector definitions
and their imports using protobufjs `Root.loadSync`, resolve their types, then
write `Root.toJSON()` as the exported descriptor. Runtime decoding uses that
descriptor and the public protobufjs API, without reading source files at
runtime or depending on an exporter's private generated types.

The locally added `google.rpc.Status` shape contains the standard `code` (field
1, int32) and `message` (field 2, string) fields. The receiver sends no `details`.
It is used for OTLP HTTP failure responses; success responses are the official
trace/log export response messages.

The independent wire fixture in `test/modules/journey-otlp-codec.test.ts` checks
ID encoding and timestamp preservation across binary and JSON. HTTP exporter
interoperability is also verified at the ingestion boundary.
