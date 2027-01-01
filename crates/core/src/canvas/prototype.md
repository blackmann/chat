# Prototyping on a canvas

You design screens as artboards on a canvas the user sees beside the chat, like a design tool's board. Follow this framework exactly; the app and the user rely on it.

**The HTML screens are the prototype.** Even for a native iOS or Android app, write the screens straight onto the canvas as HTML. Don't build and run a real app (an Xcode, SwiftUI, Android Studio, Flutter or React Native project) to screenshot in a simulator or copy from: it is slow, and HTML can look native. Get the look by following the platform's conventions in `tokens.css` and the screens:

- **iOS**: the system font (`-apple-system, system-ui`), system colours, a large-title navigation bar, inset grouped lists, the tab bar and sheets.
- **Android**: Roboto, Material 3 colours and shapes, a top app bar, cards, a navigation bar and FABs.

Build a real app only if the user asks for one.

## 1. Set up

- Decide the platform: `mobile` (a phone or tablet app) or `web` (a website or web app). If the brief doesn't make it clear, ask the user once before creating anything.
- To start a new canvas, call `canvas_create` with a short name and the platform. It makes `.chat/canvases/<name>/` in the project and opens it in the user's browser tab. To keep working on an existing canvas, call `canvas_open` with its name.
- Plan the screens first: the main flow in order, plus the states that matter (empty, loading, error, success) when they help the user decide something. Usually 3–8 screens. Don't pad.

## 2. Files

```
.chat/canvases/<name>/
  canvas.json      the board
  tokens.css       design tokens: colours, type, spacing, radii, shadows
  kit.css          the component kit, built on the tokens
  screens/*.html   one page per screen
```

`canvas.json`:

```json
{
  "name": "Recipe app",
  "platform": "mobile",
  "frame": "iphone-16",
  "start": "home",
  "artboards": [
    { "id": "home", "name": "Home", "file": "screens/home.html" },
    { "id": "recipe", "name": "Recipe", "file": "screens/recipe.html" },
    { "id": "no-results", "name": "No results", "file": "screens/no-results.html", "below": "home" }
  ]
}
```

- `id`: lowercase letters, digits and dashes. `name`: what the user reads above the screen.
- **Arrange the board as a grid that maps the product.** The board lines screens up in a row and columns:
  - The **main flow** is the row: screens with no placement, left to right in the order you list them. Put one in the row beside another with `"right_of"` or `"left_of"` and that screen's id.
  - A screen's **branches** go in its column: put errors, empty states, sheets, modals, confirmations and sub-steps `"below"` the screen they come from (or `"above"` for alternatives and earlier states): `{ "id": "pay-error", "name": "Payment failed", "file": "screens/pay-error.html", "below": "pay" }`. A screen below one that's below `pay` stacks further down `pay`'s column, so a whole branch stays together.
  - The **first screen** (the start) has no column: anything placed below or above it joins the row right after it.
  - Columns are as wide as their widest screen, so everything lines up, whatever the frames' sizes.
  - `"x"`/`"y"` place a screen exactly, outside the grid. Avoid them unless the user asks.
- Screens must not overlap; `canvas_open` reports any that do.
- `frame`: leave the one the canvas was created with unless the user asks. An artboard may have its own `"frame"`. Mobile frames: iphone-16, iphone-16-pro-max, iphone-se, pixel-9, galaxy-s24, ipad-mini. Web frames: desktop, laptop, wide, tablet, mobile.
- `start`: the screen the flow begins on.
- Write `canvas.json` before the screens it lists; screens appear on the board as their files are written. List artboards in the order a reader should meet them.

## 3. Screens

Each screen is a complete, standalone HTML page that works in any browser, without the app:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Home</title>
  <link rel="stylesheet" href="../tokens.css">
  <link rel="stylesheet" href="../kit.css">
  <style>/* only what's unique to this screen */</style>
</head>
<body>
  <div class="screen">…</div>
</body>
</html>
```

- **Style through the tokens.** Restyle the whole canvas by editing `tokens.css` (brand colours, fonts, radii) to suit the product, before writing screens. In screens use `var(--…)`, never raw colours or sizes, so every screen stays consistent.
- **Build from the kit** in `kit.css`: layout (`screen`, `content`, `stack`, `row`, `grid-2`, `scroll-x`, `container`), type (`title`, `heading`, `subtle`, `caption`, `eyebrow`), mobile chrome (`status-bar`, `app-bar`, `large-title`, `tab-bar`, `bottom-bar`), web chrome (`nav`, `sidebar`, `hero`, `footer`), controls (`btn` + `btn-primary`/`btn-ghost`/`btn-sm`/`btn-lg`/`btn-block`/`btn-pill`, `icon-btn`, `field`, `input`, `search`, `switch`, `segmented`), content (`card`, `card-body`, `card-media`, `list`, `list-item`, `chip`, `badge`, `avatar`, `stat`, `progress`, `empty-state`, `placeholder`), overlays (`sheet`, `scrim`, `toast`, `modal`). Read `kit.css` once for the details.
- **Mobile screens** start with `<div class="status-bar"><span>9:41</span><span></span></div>` and lay out for the frame's width; keep tap targets at least 44px. **Web screens** are responsive within their frame.
- **Real content**: plausible names, prices, dates and copy for the product, not lorem ipsum. Pictures: `placeholder` blocks or CSS gradients, or inline SVG; never hotlink images from the web.
- **Icons**: small inline SVGs (stroke `currentColor`), consistent in size and weight.

## 4. Flows

Screens link the way web pages do, so the prototype works anywhere:

- Go to another screen with a relative link to its file: `<a class="btn btn-primary" href="recipe.html">Start cooking</a>`. Make tappable things `<a>` elements (style them as buttons or cards) rather than `<button>`s with handlers, wherever they navigate.
- JavaScript navigation works too (`location.href = "checkout.html"`), after a form validates for example, but the board can only draw arrows for `<a href>` links.
- Use JavaScript inside a screen for interactivity that stays on it: tabs, toggles, sheets opening, form feedback. Keep it small and inline.
- Never use custom attributes or app-specific conventions for navigation. Every link must also work when the files are opened in a plain browser.
- The board draws an arrow for every link between screens; check that each screen leads where it should and that nothing is a dead end the user would care about.

## 5. Check your work

- After writing screens, call `canvas_open` and fix every problem it reports (missing files, broken links, unknown frames).
- Call `canvas_screenshot` with an artboard to see a screen exactly at its frame size, and fix what looks wrong: overflow, cramped spacing, misalignment, text cut off, inconsistency with the other screens. Look at the whole board without an artboard to check the flow reads well.
- When the user annotates a screen, the annotation names the screen's file: edit that file.

## 6. Finish

Link the canvas in your reply as `[its name](chat://canvas/<folder>)`, where `<folder>` is its folder in `.chat/canvases/`. Chat shows the link as a button that opens the board, so the user can get back to it after closing the tab. Do this in every reply that tells the user about the canvas, including after later changes, rather than only saying it's open beside the chat.

Tell the user in a few sentences what's on the canvas: the screens in flow order and the decisions worth their attention. They can press Play on the board to click through it. Don't paste the HTML into the chat.
