# Product motion

Motion is a separate layer in `frontend/src/app/motion.css`; the shared visual palette, card treatments and layouts remain unchanged.

- Short heading/section reveals soften page and tab changes. Main layout ancestors are never transformed; fixed evidence drawers keep their viewport positioning.
- Cards and controls share small hover and press feedback. Navigation and API operations run immediately, without animation timers.
- The user menu stays mounted for its open/close transition. Closed menus are inert, hidden from accessibility navigation and cannot intercept pointer events; Escape returns focus to the trigger.
- Dialogs fade/rise into place; evidence drawers enter from their existing side.
- Reduced motion disables both new motion and existing graph/loading animation. Decorative background assets remain still.
- Keep motion scoped to product pages. Workspace settings retains its current treatment.

## Coordinated collection-page entrance

Twins, Companies and Our company use `PageEntrance` to reveal their first complete content as one 240ms float-up group. Descendant panels do not run separate entrance animations. Our company waits for the initial company details and product documents/claims to settle, including error fallbacks; there is no extra animation delay. Once revealed, the group stays mounted through filters, product switches and background refreshes so inputs keep focus and the whole page does not replay. Layout containers have no retained transform after the entrance.
