# Staff workspace redesign review pack

**Independent review handoff.** Integration `7a81734` was already an ancestor and the merge reported “Already up to date.” The contract generator produced no content changes. The separate public landing draft is retained locally in stash commit `2f85044`.

| Slice | Commit | Scope |
|---|---|---|
| Staff design tokens | `794f23c` | Scoped light and dark palette, type and motion tokens |
| Workspace shell | `9f58c31` | Persistent staff destinations and responsive toolbar |
| Ledger | `ae5e571` | Narrow-screen row reflow and visible Audit action |
| Forms and feedback | `c135bac` and the final review commit | ISS-008 variance feedback, mobile target sizing, compact 320px header, browser test and JSX wording audit |

## Change boundaries

No changes to server routes, client route definitions, API helpers or endpoint call sites, landing-page components, documentation-page components, dependency manifests, or lockfiles. The existing cross-check API call and validation message are reused. Staff controls have a mobile 44px CSS minimum. The selected public page sources are unchanged. The standalone browser suite checks public, documentation, sign-in, intake and staff boundaries after shared stylesheet changes.

The JSX audit compares static text and string-valued attributes by file, excluding line movement. It records template text with ellipses for interpolated values. Computed labels, data and runtime output require review at the call site. The audit found these wording differences and no new product claims.

| Wording change | Reason |
|---|---|
| Added a second occurrence of PR tax, 2B tax and ITC risk | The ledger repeats the existing table headings inside mobile rows. These visual copies are hidden from assistive technology. |
| Added Filters | Labels the mobile disclosure for existing filters. |
| Removed one source occurrence of Workspace, Help & Documentation and Back to Website | One shared navigation component now renders the same labels in desktop and drawer contexts. The removed text also included redundant dock tooltips. |
| Removed Collapse navigation panel | The separate flyout was replaced by group toggles. Escape handling restores group focus on desktop. Keyboard behavior still needs a live walk. |

## Production bundle

Built with the same lockfile from integration and the staff forms slice in separate clean output directories. Gzip is the sum of assets compressed individually with Node zlib defaults.

| Emitted assets | Before raw (bytes) | After raw (bytes) | Before gzip (bytes) | After gzip (bytes) |
|---|---:|---:|---:|---:|
| JavaScript | 2,490,295 | 2,490,058 | 780,766 | 780,807 |
| CSS | 114,745 | 116,574 | 27,071 | 27,498 |
| All assets under assets/ | 2,721,204 | 2,722,796 | 924,071 | 924,539 |

## Paired screenshots

Chrome captured the integration baseline and final staff build with the same synthetic fixture and reduced motion enabled. The matched captures are light theme. The 390px measurements below cover both themes.

| Staff screen | 1440 px | 768 px | 390 px |
|---|---|---|---|
| Ledger | [Before](final/baseline-ledger-1440.png) · [After](final/redesigned-ledger-1440.png) | [Before](final/baseline-ledger-768.png) · [After](final/redesigned-ledger-768.png) | [Before](final/baseline-ledger-390.png) · [After](final/redesigned-ledger-390.png) |
| Invoice case | [Before](final/baseline-invoice-1440.png) · [After](final/redesigned-invoice-1440.png) | [Before](final/baseline-invoice-768.png) · [After](final/redesigned-invoice-768.png) | [Before](final/baseline-invoice-390.png) · [After](final/redesigned-invoice-390.png) |
| Close board | [Before](final/baseline-close-1440.png) · [After](final/redesigned-close-1440.png) | [Before](final/baseline-close-768.png) · [After](final/redesigned-close-768.png) | [Before](final/baseline-close-390.png) · [After](final/redesigned-close-390.png) |
| Imports | [Before](final/baseline-upload-1440.png) · [After](final/redesigned-upload-1440.png) | [Before](final/baseline-upload-768.png) · [After](final/redesigned-upload-768.png) | [Before](final/baseline-upload-390.png) · [After](final/redesigned-upload-390.png) |
| Reports | [Before](final/baseline-reports-1440.png) · [After](final/redesigned-reports-1440.png) | [Before](final/baseline-reports-768.png) · [After](final/redesigned-reports-768.png) | [Before](final/baseline-reports-390.png) · [After](final/redesigned-reports-390.png) |
| Settings | [Before](final/baseline-settings-1440.png) · [After](final/redesigned-settings-1440.png) | [Before](final/baseline-settings-768.png) · [After](final/redesigned-settings-768.png) | [Before](final/baseline-settings-390.png) · [After](final/redesigned-settings-390.png) |

## Accessibility and responsive evidence

Token contrast computed from sRGB relative luminance. These pairs exceed 4.5:1. Real-screen contrast across all states and themes is unverified.

| Foreground and background pair | Light | Dark |
|---|---:|---:|
| Primary text on canvas | 17.50:1 | 17.22:1 |
| Secondary text on canvas | 6.59:1 | 8.55:1 |
| Primary button text on action | 7.74:1 | 8.56:1 |
| Error text on canvas | 7.31:1 | 8.96:1 |

- **Keyboard walk passed.** At 390px Enter opened the navigation drawer, Tab stayed inside, and Escape returned focus to the trigger. The browser suite also checks Settings Escape and focus restoration.
- **ISS-008 passed on the redesign and failed on the baseline.** Both builds displayed the existing variance error after the synthetic 422 response. The baseline failed the linked and focused alert assertion, which the redesign passed.
- **Reduced motion passed.** Chrome emulated reduced motion and read a 0s staff duration token on all checked views. The normal-motion experience relies on the standalone suites.
- **Long Hindi vendor names passed the width check.** The synthetic name rendered in ledger rows, mismatch view and invoice case. In the redesigned ledger, the three sampled vendor cells each measured 160px in both visible and scroll width. The invoice vendor line measured 318px in both.
- **Mobile touch targets passed for the tested fixtures.** All 452 measured visible, enabled controls and links at 390px met the 44px width and height minimum.
- **390px horizontal overflow passed for all eleven staff routes and Settings in both themes.** The document stayed 390px wide on all 24 checks. Dashboard, close, vendor and invoice retain scoped horizontal table scrollers. The ledger did not need a horizontal scroller.

## UNVERIFIED

Physical devices, screen-reader announcements and manual review across assistive technologies remain unverified. The Chrome measurements describe only the synthetic fixture states. Screenshots are light-theme captures. Dynamic changes to vendor names beyond the tested fixture and all possible empty, permission and data states were not exhaustively measured.

Raw gates, the baseline and final browser output and the JSX audit are in the [staff handoff evidence](../../agents/evidence/T-062/staff-handoff).
