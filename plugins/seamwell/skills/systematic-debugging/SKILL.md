---
name: systematic-debugging
description: Use for any bug, test failure or unexpected behaviour, before proposing a fix.
---

# Systematic debugging

Don't guess at patches. Find the root cause, then fix it once.

1. **Reproduce.** Get a reliable failing case: a test, a command, an input. Write down the exact error.
2. **Read the error properly.** The full message and stack trace, the file and line. Check the obvious first: typos, wrong types, missing config.
3. **Narrow it down.** What changed recently (`git log`, `git diff`)? Where does good data become bad? Add temporary logging or assertions at boundaries rather than reasoning in your head.
4. **Form one hypothesis** and test it with the smallest experiment. If it's wrong, drop it and form the next one from what you learned.
5. **Fix the root cause,** with a test that covers it. Remove temporary logging.
6. **If three fixes in a row fail,** stop and question the design or your assumptions, and tell the user what you've found.
