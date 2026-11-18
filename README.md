# 商机分身 · Living Deal Twin

**知己知彼，出海有底**

商机分身 helps export managers assess an overseas deal, preview a possible next move, and update the assessment when new evidence arrives.

| Folder | Responsibility |
| --- | --- |
| `frontend/` | Next.js pages, components and the typed API client |
| `backend/` | FastAPI routes, deal evaluation, provider adapters, jobs and database migrations |
| `contracts/` | Generated OpenAPI and shared demo fixtures |
| `scripts/` | Local development and demo commands |

This commit establishes the folder layout. Setup and verification commands will be documented alongside the runnable applications.

Keep case rules in the backend and reuse them for what-if previews and saved assessments. Validate provider responses before they reach the domain layer. Use tracked database migrations and test the paths that can change case state or expose evidence. Keep credentials in local or deployment environment settings.
