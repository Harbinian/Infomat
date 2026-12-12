# Process review service

Independent local review application (3090). Follow [职责分工](../README.md#职责分工) for ownership and handoffs. Use the batch confirmed by the user and traceable meeting decisions. Keep unresolved matters open.

- Only change this application and its necessary root navigation/glossary entries. Never modify or call MDM platform/3001 or a formal database.
- Default local operation is loopback-only. User-authorized Docker rehearsal uses its dedicated SQLite store and approved LAN binding. The MySQL candidate uses a separate database and account on the loopback rehearsal path. Both paths use clearly labeled synthetic rehearsal identities. Neither authenticates real employees or establishes an employee master.
- Preserve imported source bytes, file identity, unresolved facts, revisions and audit history. Never infer effective versions, business ownership, review completion or issue closure from filenames/IDs.
- Browser code uses only this service's API. Keep graph dependencies local to this package.
- Use the [desktop baseline](../../AGENTS.md#当前阶段). Preserve unsaved form input on navigation, refresh failures, concurrent update conflicts and identity changes.
- Keep test scripts and fixtures local and ignored. Document direct checks in [README](README.md) and keep test commands out of package.json.
- `API.md` is the integration contract for this implementation. Update it and README when behavior changes.
