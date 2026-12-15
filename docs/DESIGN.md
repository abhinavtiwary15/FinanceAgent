# FinAgent visual system

The landing and workspace share the semantic tokens in src/shared/index.css.

| Token | Value | Application |
|---|---|---|
| Charcoal | #191C1A | Public canvas, workspace navigation and dark text |
| Graphite | #2C312D | Layered dark surfaces |
| Champagne | #B39A65 | Brand details, connections and selected navigation |
| Deep Emerald | #244D43 | Primary actions and accessible accent text |
| Warm Ivory | #F5F2EB | Workspace canvas and light foreground |
| Porcelain | #FCFBF8 | Working surfaces, forms and dialogs |
| Muted Red | #A64238 | Risk and errors |
| Champagne highlight | #D9C69C | Focus on dark surfaces |
| Analytical series | #54796D and #78887F | Chart fills on light surfaces |
| Action wash and hover | #DDEADF and #CFE0D3 | Pale control backgrounds |

Cormorant Garamond uses local upright and italic files for editorial display. Manrope serves body text and controls. IBM Plex Mono serves financial figures, identifiers and technical metadata. The repository contains the Cormorant Garamond and Manrope SIL Open Font License notices.

Use df-button with primary, secondary or destructive styling, and df-icon-button with an accessible label for compact controls. Use df-field-label and df-field for fields, and df-notice and df-status for feedback. Keep status text visible alongside color. Existing financial utilities map to the shared palette so those screens can retain their structure until their redesign.

The workspace uses a light content canvas and a dark navigation shell. Below 1024px the navigation opens in a modal drawer. Source and client filters remain on their respective screens.

## Public landing and branding

src/shared/brand.mjs owns the FinAgent name, positioning, metadata and asset references. The landing, sign-in and workspace share the geometric F mark.

The public page contains static illustrative synthetic data. GSAP maps native scrolling to the sculpture poses, draws the page-length SVG filament and reveals sections. Mobile, reduced-motion and browsers without WebGL use the locally served WebP; the sculpture bundle loads separately on supported desktop and tablet layouts. The product and investigation previews require no session or API calls.

Launch Workspace uses the existing authentication flow. The official public demo uses its synthetic open-mode session. Firm deployments can use bearer-token sign-in.
