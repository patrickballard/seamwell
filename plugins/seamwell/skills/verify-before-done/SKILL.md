---
name: verify-before-done
description: Use before saying any task is finished, fixed or passing.
---

# Verify before you say it's done

Evidence before claims. Before you say "fixed", "done" or "tests pass":

1. **Run the checks** that prove it, fresh, now: the test suite (or the relevant part), the type checker, the build or linter if the project uses them.
2. **Read the output.** Count failures. A command that exited 0 with errors in its output isn't a pass.
3. **Check the actual behaviour** the task asked for, not only that the code compiles: run the script, call the endpoint, exercise the edge case.
4. **Say exactly what you verified** and how, and what you couldn't verify. "Tests pass (42/42, npm test)" not "should work".

If something fails, say so plainly with the output. Never weaken or skip a test to make it pass.
