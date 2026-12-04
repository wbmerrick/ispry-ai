---
name: iSpry.ai
description: Calm clinic telehealth — soft sage on clinical paper, Bricolage display, white intake composer
colors:
  paper: "#F5F8F6"
  surface: "#FFFFFF"
  surface-soft: "#F0F5F2"
  line: "#D5E0DA"
  text: "#14241E"
  text-muted: "#5E7368"
  accent: "#217A61"
  accent-deep: "#1A6550"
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
    textColor: "#3A4F46"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "42px"
---

# Design System — iSpry.ai

## Product Context

Persuade-mode marketing + intake for physician-led Tennessee telehealth. Brand first on the hero (`iSpry.ai`), action line `Just ask.`, then the Spry composer. Soft clinic paper and sage green set a calm primary-care feel (One Medical energy); sage is accent and action, not atmosphere fog.

## Foundations

- **Hero atmosphere:** full-bleed bright clinic lounge photograph (`/media/hero-*.avif`) with a soft ink readability wash that fades into clinic paper — light type on the first viewport
- **Soft sage** (`#217A61`) for primary buttons, membership fill, focus borders, and light-surface brand accents
- **Hero mint** (`#7BC4A8` / `--acc-hero-mint`) only on the dusk-washed hero (`.ai`, period, Telehealth/Tennessee accents)
- **Mark:** soft medical cross in the sage tile (not a spark/starburst)
- **Display:** Bricolage Grotesque 800; body IBM Plex Sans; labels IBM Plex Mono uppercase
- **Depth:** soft clinic shadows on composer and panels — no glow stacks
- **Motion:** hero fade-in; logo mark + sage period settle; composer focus lift; section reveal on scroll; respect `prefers-reduced-motion`

## Components

- Primary pill button (sage on white text); ghost outline for Sign in
- White paper composer → chat shell once conversation starts
- Starter chips under composer (white surface; sage on hover)
- Membership price panel is solid sage; one-time visit is quiet white panel
- Account modal and handoff forms share surface/line tokens on light scheme

## Layout

- Sticky header: dark glass over the hero, light frosted bar after scroll (phone · license · reviewed 24/7) + Sign in
- First viewport: brand H1 (`iSpry.ai`) → Just ask. → subheading (Physician-reviewed Telehealth built for Tennessee) → lede that states the care flow (account → chat → physician → pharmacy) → composer CTA **Ask Spry**
- Just below the fold: starter chips + physician strip (hidden once chat opens)
- Below: How (video + Account / Chat / Summary / Doctor→Pharmacy steps) → Pricing → Limits → FAQ → Doctor → sage-charcoal footer safety

## Do / Don't

**Do:** keep the clinic calm; brand larger than slogans; one primary action in the hero (Ask Spry); soft sage on light, hero mint only on the photo.  
**Don't:** acid lime; dark neon AI chrome; purple SaaS gradients; cream + terracotta editorial; invent clinical claims or reviews.
