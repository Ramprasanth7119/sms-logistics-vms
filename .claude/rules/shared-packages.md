---
paths:
  - "packages/contracts/**"
  - "packages/domain/**"
  - "packages/permissions/**"
---

# Shared package rules (contracts, domain, permissions)

- `@vms/contracts` is the contract between the server and the screens: a change here changes both sides, so update both in the same branch. Request schemas reject unknown fields where the old DTO did.
- `@vms/domain` holds pure rules (decimal money, IST dates, ids, geo): no MongoDB, no Next, no browser APIs. Money and date changes need tests for zero, negatives, rounding and month or day edges.
- `@vms/permissions` defines roles and permission keys. Adding or widening a permission is an owner decision.
- These packages are used from their builds: after a change, restart the dev server (and build them for the integration tests).
