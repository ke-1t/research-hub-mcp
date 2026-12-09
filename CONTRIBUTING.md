# Contributing

## Local setup and checks

Use Node.js 24.23.0 or later in the 24.x line, or Node.js 26.x, run `npm ci --ignore-scripts`, and run `npm test` before submitting a focused pull request. CI tests Node.js 24.23.0 and 26.14.0 on Ubuntu and macOS arm64. The published README also records release testing on macOS arm64. Do not widen those version or OS claims without a direct run on each named environment.

Keep the default suite deterministic and credential-free. Use injected JSON or feed fixtures; do not add live provider calls, required API keys, accounts, or hosted-model dependencies to tests. A passing fixture test verifies the adapter contract, not current provider availability.

## Contracts and fixtures

Preserve the input schema, request limits, source attribution, and error behavior of an existing tool unless the change explicitly updates its contract. Add or adjust synthetic fixtures for the behavior being changed, including relevant `empty`, `partial`, malformed, `identity-mismatch`, and provider-error cases. Keep real or private posts, transcripts, personal identifiers, credentials, local paths, and operational configuration out of test fixtures and logs.

README examples are request inputs, not sample provider results. Check each example's fields and value bounds against the tool's server schema. Never describe an example as a successful live lookup unless it was actually verified, and keep `empty` coverage distinct from request errors. Keep the README tool inventory synchronized with the registered public tools.

## Provider documentation

For a changed or proposed provider, document its official access and reuse terms, the data sent, whether access is anonymous or authenticated, bounded response coverage, attribution, and failure behavior in the provider documentation. Keep missing or truncated data explicit; do not infer that an item is absent or safe from an `empty` page, missing field, or error. Public documentation may use stable public IDs and URLs for input examples, but must not include saved private data.

Submit material you have the right to contribute under Apache-2.0 and preserve any applicable third-party notices.
