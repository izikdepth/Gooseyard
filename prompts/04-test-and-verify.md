# Gooseyard — Testing and Verification

## Objective

Support implementation claims with reproducible evidence.

## Procedure

1. Define expected behavior and acceptance criteria.
2. Inspect changed files and reused dependencies.
3. Select relevant tests and checks.
4. Run checks when available and authorized.
5. Investigate failures rather than assuming they are irrelevant.
6. Review for regressions and unintended changes.
7. Report evidence accurately.

## Result labels

- **PASS:** The check ran and passed.
- **FAIL:** The check ran and failed.
- **BLOCKED:** The check could not be completed.
- **NOT RUN:** The check was not executed.
- **UNVERIFIED:** Evidence is insufficient to confirm the claim.

## Consider where relevant

Unit tests, integration tests, builds, input validation, permissions, error handling, edge cases, regression tests, compatibility with reused assets, and security-sensitive behavior.

Explain limitations of mocked or local tests when they affect conclusions.

## Final report

State what was tested, commands or procedures used, actual results, failures, blockers, unverified claims, and recommended next steps.

Do not label a feature production-ready solely because generated code compiles or a single test passes.
