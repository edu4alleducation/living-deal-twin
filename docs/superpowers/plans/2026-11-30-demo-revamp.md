# Website chat and demo revamp implementation plan

> Use the existing website conversation, evidence, delivery, and demo reset services.

**Goal** Deliver seven inspectable seeded stories, seven repeatable website walkthroughs, and self-serve general-chat exercises.

**Architecture** Preserve structured reply data in the website feed. Use the normal web intake and mutation endpoints to build demo history and capture the verified baseline. Verify local behavior separately from live provider behavior.

- [ ] Test and implement structured replies, actions, sources, and clarification choices.
- [ ] Build the case documents and crate images. Check IDs, revisions, values, rendering, and cited pages.
- [ ] Replay each seed from website intake and verify persisted messages and deal state before capturing the baseline.
- [ ] Run seven fresh website paths and general-chat exercises, including alternate phrasing and live Zhihu checks.
- [ ] Exercise Clear in the rehearsal workspace. Verify the new baseline survives and replay-only deals and chats are removed.
- [ ] Replace the old demo baseline in the target workspace after the replacement passes verification.
