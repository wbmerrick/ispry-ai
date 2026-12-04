---
name: iSpry.ai
description: Stark titanium telehealth — lunar paper, near-black ink, Tesla red accent, Bricolage display
colors:
  paper: "#F4F4F2"
  surface: "#FFFFFF"
  surface-soft: "#EFEFEF"
  line: "#D0D0CE"
  text: "#0B0B0C"
  text-muted: "#5C5C60"
  accent: "#E82127"
  accent-deep: "#B5141A"
  accent-hero: "#FF4D52"
  danger: "#C9443A"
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
    textColor: "#FFFFFF"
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
    backgroundColor: "{colors.surface}"
    textColor: "#3A3A3C"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "42px"
---

# Design System — iSpry.ai

## Product Context

Persuade-mode marketing + intake for physician-led Tennessee telehealth. Brand first on the hero (`iSpry.ai`), action line `Just ask.`, then the Spry composer. The palette is aerospace-stark: lunar titanium paper, near-black ink, and Tesla red as the only saturated accent — high contrast, minimal, industrial.

## Foundations

- **Hero atmosphere:** full-bleed clinic lounge photograph (`/media/hero-*.avif`) with a black ink readability wash that fades into lunar paper — light type on the first viewport
- **Tesla red** (`#E82127`) for primary buttons, membership fill, focus borders, and light-surface brand accents
- **Hero signal** (`#FF4D52` / `--acc-hero`) only on the photo wash (`.ai`, period, Telehealth/Tennessee accents)
- **Mark:** soft medical cross in the red tile (not a spark/starburst)
- **Display:** Bricolage Grotesque 800; body IBM Plex Sans; labels IBM Plex Mono uppercase
- **Depth:** soft graphite shadows on composer and panels — no glow stacks
- **Motion:** hero fade-in; logo mark + red period settle; composer focus lift; section reveal on scroll; respect `prefers-reduced-motion`

## Components

- Primary pill button (Tesla red on white text); ghost outline for Sign in
- White paper composer → chat shell once conversation starts
- Starter chips under composer (white surface; red on hover)
- Membership price panel is solid red; one-time visit is quiet white panel
- Account modal and handoff forms share surface/line tokens on the light scheme

## Layout

- Sticky header: dark glass over the hero, light frosted bar after scroll (phone · license · reviewed 24/7) + Sign in
- First viewport: brand H1 (`iSpry.ai`) → Just ask. → subheading (Physician-reviewed Telehealth built for Tennessee) → lede that states the care flow (account → chat → physician → pharmacy) → composer CTA **Ask Spry**
- Just below the fold: starter chips + physician strip (hidden once chat opens)
- Below: How (video + Account / Chat / Summary / Doctor→Pharmacy steps) → Pricing → Limits → FAQ → Doctor → near-black footer safety

## Do / Don't

**Do:** keep contrast high; brand larger than slogans; one primary action in the hero (Ask Spry); Tesla red on light, hero signal red only on the photo.  
**Don't:** soft sage clinic greens; acid lime; purple SaaS gradients; cream + terracotta editorial; invent clinical claims or reviews.
