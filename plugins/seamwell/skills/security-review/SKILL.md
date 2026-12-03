---
name: security-review
description: Use when reviewing or writing code that handles user input, auth, secrets, files, shell commands or payments.
---

# Security review

Check the change, and the code it touches, for:

- **Injection:** SQL, shell, HTML/JS (XSS), path traversal, template injection, SSRF. Is untrusted input ever concatenated into a query, command, path, URL or markup?
- **Auth:** missing permission checks, checks done only in the UI, IDs a user can change to reach someone else's data.
- **Secrets:** keys or tokens in code, logs, error messages, URLs or client bundles.
- **Input handling:** missing validation of type, size and range; unsafe deserialisation; regexes that can run away.
- **Money and state:** races on balances or stock, retries that double-charge, webhooks without signature checks.
- **Dependencies:** new packages, and whether they're needed.

Report each finding with the file and line, how it could be exploited, and the fix. Say plainly when you find nothing.
