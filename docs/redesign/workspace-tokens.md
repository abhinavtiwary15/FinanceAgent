# T-062 · Staff workspace tokens

Phase A lives in the lazy workspace stylesheet. The signed-in shell owns the palette. Public pages, sign-in, client intake and documentation keep their separate themes. The current theme initializer reads `decisionforge_theme` and follows the OS when no preference is stored.

| Purpose | Light | Dark |
| --- | --- | --- |
| Shell | #F2F3F7 | #141519 |
| Canvas | #FFFFFF | #0C0D10 |
| Raised | #F7F8FB | #17191E |
| Text | #171923 | #F0F1F5 |
| Secondary text | #555D70 | #A7ACB9 |
| Link and focus | #254BB0 | #A5BFFF |
| Action / text | #254BB0 / #FFFFFF | #A9C3FF / #10254D |
| Selection | #EAF0FF | #1C263D |
| Warning | #904306 | #FFBD77 |
| Error | #A02A32 | #FF918C |

Use the semantic action, warning, error, success and focus pairs. Reserve the thin divider for decoration. Fields use the stronger field line. Keep a visible text label on every risk and status. The current inverse toolbar uses its own foreground and background pair until Phase B switches the navigation frame to the shell surface.

Use Manrope for headings, Segoe UI and the system stack for controls, tabular numbers for amounts, and the bundled Devanagari face for Hindi. Use multiples of the 4px space unit (1, 2, 3, 4, 5, 6, 8, 10, 12). Controls, panels and frames use radii of 8, 12 and 16px respectively. Reserve shadows for elevation. The motion token falls from 160ms to zero under reduced motion. The subsequent component slices apply the new metrics.

Run `node --test tests/ui/workspace-tokens.test.cjs` to check the declared colour pairs. The test checks 4.5:1 for text and 3:1 for controls and focus. Rendered typography, overlap, focus and real screen contrast require the browser pass. Compare both themes against the same revision before Phase A with identical synthetic records at 1440, 768 and 390px.
