# Cipher employee rollout

The Saffron SQLite source stays read-only. Application records, authentication and audit events live in the separate Cipher database. Deployment and merging remain separate decisions.

| Phase | Employee outcome | Acceptance checks |
| --- | --- | --- |
| 1. Identity | Production authenticator sign-in, separate demo, explicit SQL permission | Reject missing and reused codes, unauthorised SQL and role spoofing. Verify sign-out. |
| 2. Daily work | Search by customer or ticket, use guided tasks or plain English, view role-specific reports | Run known Saffron examples. Never execute free text. Deny unsupported queries. Measure lookup time. |
| 3. Cases and approvals | Support and KYC workflows, internal case history, short-lived access | Test ownership, reason, independent approval, reauthentication, revocation, expiry, audit failure and scope. |
| 4. Transparency | Field explanations, replay and a fictional interactive sandbox | Show only safe outputs. Compare decisions with gateway metadata. Respect reduced motion. |
| 5. Governance | Grouped discovery, drift, policy impact, rollback, activity, investigations and alerts | Preserve review gates. Validate before publishing. Test permissions and version conflicts. |
| 6. Experience | Light-first responsive shell, liquid theme transition, navigation, search, notifications and shortcuts | Check keyboard, phone, desktop, focus, contrast and loading/error states. |
| 7. Release review | Reproducible setup, provenance, security and speed checks | Run Python, browser, build, lint and formatter checks. Verify source fingerprints and Git exclusions. Record gaps. |

Keep rendering independent of animations. Match simple requests locally before invoking the optional on-device intent classifier. Its output can select only a named task. The gateway makes every access decision. Do not store raw prompts, search results or elevated fields in browser storage.

## Local latency check

Run `python scripts/benchmark_workspace.py` with the development dependencies and Saffron source installed. The script uses a disposable app database and measures the in-process API, including auditing. It excludes browser and network time.

A local 20-request run measured 73.9 ms median and 106.1 ms p95 for contact search. Workspace loading measured 7.1 ms median and 11.5 ms p95. These figures reflect this machine and a small sample. Production load testing remains necessary.
