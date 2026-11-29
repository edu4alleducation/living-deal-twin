# Workspace Twin workflows implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Support the complete Twin journey directly in the website and through optional chat and Feishu entry points.

**Architecture:** Reuse the current assessment, investigation, and decision services. Persist workspace files, explicit targets and review decisions, and use recorded events for the progress view. Validate the same paths with captured demo scenarios.

**Tech Stack:** FastAPI, SQLAlchemy, PostgreSQL, Next.js, Playwright, and Feishu.

**Spec:** [Platform agent direction](../../platform-agent-direction.md) and the agreed website-first workflow, excluding item 5.

## Release checks

- [x] Add private chat history, reopening, and context for follow-up questions with an explicit choice when several deals are referenced.
- [x] Persist nested folders and shared file links. Exercise direct upload, download, reuse, and moving in a running website.
- [x] Assess PDF and typed enquiries before creating the Twin. Exercise approval, retries, and corrected drafts.
- [x] Route answers and files to the pending check. Exercise direct upload, chat, and Feishu callback paths in the test workspace.
- [x] Add company and product maintenance, independent partner creation, and stand-alone compliance PDF intake with review and source links.
- [x] Add optional task starters, entity navigation, and the responsive deal progress view with recorded issues, options, decisions, and evidence.
- [x] Replay all five seeded deals with distinct PDFs, live screening, and country-specific checks against disposable PostgreSQL. Verify the saved baseline after a trial edit and upload.
- [ ] Run the new version through the live Feishu event subscription, apply the Supabase migration with the migration role, and verify the deployed site.
