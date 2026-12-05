---
name: iSpry.ai
description: Dark mountain telehealth — acid lime brand on ink, Bricolage display, glass composer
colors:
  ink: "#07080C"
  surface: "#12161F"
  surface-deep: "#0E1219"
  line: "#232938"
  text: "#F4F2EB"
  text-muted: "#A3AABB"
  accent: "#D7FF3F"
  danger: "#FF6B5B"
typography:
  display:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontWeight: 800
    letterSpacing: "-0.045em"
  body:
    fontFamily: "IBM Plex Sans, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "13px"
    letterSpacing: "0.12em"
rounded:
  pill: "999px"
  composer: "24px"
  panel: "28px"
spacing:
  section: "104px"
  wrap: "32px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "48px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 22px"
    height: "48px"
  chip:
    backgroundColor: "rgba(7,8,12,.55)"
    textColor: "#E8ECF4"
    rounded: "{rounded.pill}"
    padding: "0 20px"
    height: "46px"
---

# Design System — iSpry.ai

## Product Context

Persuade-mode marketing + intake for physician-led Tennessee telehealth. Brand first on the hero (`iSpry.ai`), action line `Just ask.`, then the Spry composer. A full-bleed dusk interior is the hero atmosphere; acid lime is accent, not fog.

## Foundations

- **Hero photograph** (`/media/hero-*.avif`) with an ink readability wash so type stays AA — no lime radial, no grain overlay
- **Acid lime** (`#D7FF3F`) for brand `.ai`, primary buttons, membership fill, and focus borders only
- **Mark:** eight-ray spark in the lime tile (restored Dec 5, 2026; the Dec 4 medical cross was reverted)
- **Display:** Bricolage Grotesque 800; body IBM Plex Sans; labels IBM Plex Mono uppercase
- **Depth:** one soft shadow on the composer — no glow stacks
- **Motion:** short hero fade-in; logo mark + lime period settle; composer focus lift; section reveal on scroll; respect `prefers-reduced-motion`

## Components

- Primary pill button (lime on ink); ghost outline for Sign in
- Quiet glass composer → chat shell once conversation starts
- Starter chips under composer (neutral outline; lime on hover)
- Membership price panel is solid lime; one-time visit is quiet dark panel
- Account modal and handoff forms share surface/line tokens

## Layout

- Sticky dark-glass header over the hero (phone · license · reviewed 24/7) + Sign in
- First viewport: brand H1 (`iSpry.ai`) → Just ask. → subheading → lede (account → chat → physician → pharmacy) → composer CTA **Ask Spry**
- Just below the fold: starter chips + physician strip (hidden once chat opens)
- Below: How (video + Account / Chat / Summary / Doctor→Pharmacy steps) → Pricing → Limits → FAQ → Doctor → footer safety

## Do / Don't

**Do:** ship the dusk hero photograph; brand larger than slogans; one primary action in the hero (Ask Spry); lime as accent only.  
**Don't:** lime atmosphere fog; grain theater; purple SaaS gradients; invent clinical claims or reviews.
