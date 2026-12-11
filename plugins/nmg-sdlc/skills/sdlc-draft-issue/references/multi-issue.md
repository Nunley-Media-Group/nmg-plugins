# Multi-Issue Splitting Rules

Split a request into multiple issues only when deliverables are independently
implementable, verifiable, and valuable (for example: separate backend API
contract, mobile UI, or independent bug fixes).

1. Assign each draft a local `planId` (`1`, `2`, ...) in topological order.
2. Confirm the split with the user once before finalizing details.
3. Keep issue bodies free of `Depends on #N` prose; record edges as
   `{"issue": <number>, "blockedBy": <number>}` after creating the issues and
   apply them with `<plugin-root>/scripts/gh-issue-deps.mjs apply`.
4. Note: If any issue contains a breaking change that should trigger a major
   version bump during `sdlc-deliver`, include `**Version bump**: major` only
   when explicitly approved by the user.
