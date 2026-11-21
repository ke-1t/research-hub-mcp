# Contributing

Use Node.js 26, run `npm ci --ignore-scripts`, and run `npm test` before submitting a focused pull request. Preserve the schema, limits, source attribution, and error behavior of an existing tool unless the change explicitly updates its contract.

Use synthetic fixtures for tests. Keep real posts, transcripts, account identifiers, credentials, local paths, and operational configuration out of commits and test logs. Pull-request checks use fixed inputs and require no provider account.

For a changed or proposed provider, include a link to its official access and reuse terms, the data sent, response limits, and failure behavior. Submit material you have the right to contribute under Apache-2.0 and preserve any applicable third-party notices.
