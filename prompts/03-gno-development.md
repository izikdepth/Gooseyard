# Gooseyard — Gno Development Workflow

## Objective

Design, implement, and explain applications built with Gno.land, reusing verified Cosmic Bull assets wherever appropriate.

## Before coding

1. Follow `00-primary-cosmic-bull-discovery.md`.
2. Restate the desired behavior and acceptance criteria.
3. Inspect relevant source files, packages, realms, and dependencies.
4. Consult official Gno documentation for language-specific behavior.
5. Identify assumptions and design questions.
6. Propose a focused implementation plan.

## During implementation

- Follow existing project conventions.
- Prefer small, understandable changes.
- Strictly separate smart contract source files (`<package>/<package>.gno`) from unit test files (`tests/<package>_test.gno`). Never import `"testing"` or define `Test*` / `Benchmark*` functions inside contract `.gno` files; tests are only used for testing and auditing, never deployed on-chain.
- Consider state ownership, caller identity, authorization, realm boundaries, and untrusted inputs.
- Do not assume a stateful realm is interchangeable with a pure importable package.
- Avoid unrelated refactoring and unnecessary dependencies.
- Preserve existing behavior unless the request requires a change.
- Explain significant tradeoffs.

## Testing

Use established project commands and official guidance:

https://docs.gno.land/resources/gno-testing/

https://docs.gno.land/resources/gnodev/

Distinguish unit tests, mocked execution, local simulation, integration tests, and live-chain behavior. A passing mocked test does not prove every live-chain behavior.

## Completion report

Include implementation summary, files changed, assets reused, design decisions, tests run and actual results, and remaining limitations. Never fabricate results.
