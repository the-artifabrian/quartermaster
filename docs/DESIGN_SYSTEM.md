# Design system

Quartermaster should feel like a warm, quiet cookbook that also works as a
kitchen tool. This file holds durable visual rules, not a screen-by-screen
duplicate of the code.

For product voice, see [COPYWRITING.md](./COPYWRITING.md). For product terms,
see [GLOSSARY.md](../GLOSSARY.md).

## Core rules

- Design phone-first for one-handed use and a phone propped on a counter.
- Use at least 44px touch targets and 16px body text for cooking surfaces.
- Keep content flat on the near-white page. Use hairline dividers, not a stack
  of cards.
- Elevation belongs to overlays: menus, popovers, sheets, dialogs, and toasts.
- Green means interactive. It also marks today and now, and the small dots for
  something new. Headings stay ink.
- Recipe imagery carries warmth. Shopping, Staples, settings, and Menus stay
  imageless.
- Prefer fewer controls and fewer words. Reveal secondary actions only when
  relevant.

## Type

- **Newsreader** for titles only: tab, page and sheet titles, a Recipe's title,
  day and section headings, an empty state's heading, a step's numeral.
  Everything you read is in the sans, names in rows included (a Shopping item, a
  dish on Plan, a Recipe or Menu in a list or a picker), at weight 500
  (`font-medium`). Titles are weight 500 too, which `font-serif` sets on its own
  (`app/styles/tailwind.css`), so a serif title takes no weight class. The files
  carry weights 400 to 600 only, so never ask the serif for less or more. The
  roman has an optical-size axis the browser sets from the font size, and there
  is no italic file. The serif sets lining figures, and `tabular-nums` adds to
  them.
- **Schibsted Grotesk** for everything that is not a title: names, running text,
  controls, labels, metadata and navigation, weights 400 to 700. Running text is
  400, names 500 and amounts 600. It has no italic file, so the app does not set
  the sans in italic.

All fonts are self-hosted: the files sit in `app/assets/fonts/` as `latin` and
`latin-ext` subsets (the Households write Romanian), and `app/styles/fonts.css`
declares them, so a face downloads only when a page uses it. `app/root.tsx`
preloads the two latin files every page sets first, Newsreader and Schibsted
Grotesk, the homepage included.

Headings balance their lines (`text-wrap: balance` in
`app/styles/tailwind.css`). Long reading text, such as a Recipe's description,
steps and notes, uses `text-pretty` so a paragraph doesn't end on a single word.
Browsers without it wrap as usual.

Useful sizes. They hold at every width, so a wider screen reads in a phone's
sizes and only the layout changes:

| Use                                                                               | Size                                                                                |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Tab title (`TabTitle`)                                                            | 40px Newsreader, 1.05 lines                                                         |
| Recipe title (`text-recipe-title`)                                                | 36px Newsreader, 1.1 lines                                                          |
| Menu title (`text-menu-title`), on its page and shared                            | 32px Newsreader, 1.125 lines                                                        |
| Any edit, Import, Settings or signed-out form's title (`text-edit-title`)         | 28px Newsreader, 1.15 lines                                                         |
| Plan's day heading on a phone                                                     | 31px Newsreader                                                                     |
| Recipe or Menu section heading (`text-recipe-section`)                            | 24px Newsreader                                                                     |
| A section of the Recipe or Menu form, a Household section (`text-recipe-section`) | 24px Newsreader                                                                     |
| Other page title (not found, offline)                                             | 24px Newsreader                                                                     |
| Plan dish, a phone's day and the desktop week (`text-dish`)                       | 17px Schibsted Grotesk, 19px under a Dinner's photo (`text-dish-photo`)             |
| Recipe or Menu row or card (`text-list-name`)                                     | 17px Schibsted Grotesk                                                              |
| Shopping item, Staple, a row's name in Settings (`text-item-name`)                | 17px Schibsted Grotesk                                                              |
| A closed ingredient row in the Recipe form (`text-item-name`)                     | 17px Schibsted Grotesk, weight 400                                                  |
| A Recipe card's name in the Menu form (`text-item-name`)                          | 17px Schibsted Grotesk, weight 500                                                  |
| The line that says an import is running (`text-item-name`)                        | 17px Schibsted Grotesk, weight 500                                                  |
| A step (`text-step`)                                                              | 17px Schibsted Grotesk, 1.6 lines; its numeral 24px Newsreader (`text-step-number`) |
| An ingredient (`text-ingredient`)                                                 | 17px Schibsted Grotesk, 1.45 lines                                                  |
| Body, a full-size button's label, a field's text                                  | 16px Schibsted Grotesk                                                              |
| UI label: small buttons, chips, the segmented control, confirm sheets             | 14px Schibsted Grotesk                                                              |
| Small label (`text-label`)                                                        | 13.5px Schibsted Grotesk, weight 600                                                |
| Caption                                                                           | 13px Schibsted Grotesk                                                              |
| Tiny navigation label                                                             | 11px Schibsted Grotesk                                                              |

The Plan dish sizes (`text-dish`, `text-dish-photo`), the list row size
(`text-list-name`), the Shopping item and Staple size (`text-item-name`), the
Recipe page's sizes (`text-recipe-title`, `text-recipe-section`,
`text-ingredient`, `text-step`, `text-step-number`), a Menu's title size
(`text-menu-title`), the edit screens' title size (`text-edit-title`) and
`text-label` are font size tokens in `app/styles/tailwind.css`, each set once,
and `cn` in `app/utils/misc.tsx` knows them. A `leading-*` class beside one of
them wins over the size's own line height, so a class list that has both names
the line height again (`leading-(--text-step--line-height)`).

A small label (a Meal's label, the weekday in Plan's strip and over its day, the
groups of a picker, a heading inside a Recipe's ingredients, a Recipe's facts
and its Notes) is sentence case at weight 600 with no tracking:
`text-label font-semibold`. A field's label is the same small label, muted; the
shared `Label` sets it, so every form has it, and on a phone it has its own line
above the field. The groups of Settings are small labels too, and the sections
of the Recipe form and the Menu form's Recipes heading are section headings. No
label is uppercase or letter-spaced on screen. A printed Recipe keeps its
uppercase headings.

Every tab's own page (Recipes, Menus, Staples, Plan, Shopping, Settings) opens
with its title in `TabTitle`, beside the controls of its row.

Running text uses a 1.5–1.7 line height. Recipe detail is deliberately generous
for arm’s-length reading.

## Color

Near-white paper, ink, and one bottle green:

| Token                             | Light     | Dark      | Use                                   |
| --------------------------------- | --------- | --------- | ------------------------------------- |
| background                        | `#FBFBF8` | `#151513` | the page                              |
| card (and popover)                | `#FFFFFF` | `#1E1E1B` | sheets, menus, the header and tab bar |
| foreground                        | `#1A1915` | `#EFEDE6` | text                                  |
| muted foreground                  | `#69665E` | `#A5A299` | secondary text                        |
| faint                             | `#76736B` | `#8F8C84` | checked and cooked rows               |
| border (and input)                | `#E3E1D9` | `#2F2E2A` | hairlines                             |
| control edge                      | `#8A867D` | `#77746C` | empty check circles and boxes         |
| muted (and secondary)             | `#F1F0EA` | `#242421` | fields, quiet buttons, pressed rows   |
| primary                           | `#1F5A3D` | `#8CC9A4` | green text: links, icons, today       |
| primary fill                      | `#1F5A3D` | `#2C7551` | buttons and filled circles            |
| primary tint                      | `#E6EFE8` | `#1D2B23` | selected chips, a row just added      |
| destructive                       | `#B3261E` | `#B3261E` | red button fills                      |
| foreground-destructive (red text) | `#A8281F` | `#F0A198` | errors, Delete labels, bad input      |

Green comes in two: `text-primary` for green text and icons, and
`bg-primary-fill` for anything filled, always with white text
(`text-primary-foreground`) on it. In light mode they are the same green; dark
mode needs a lighter green for text than a fill can take under white text. A
small dot or a marker bar is drawn like an icon, in `bg-primary`. Selected and
just-added states take `bg-primary-tint`, with ink or green text.

Faint text clears 4.5:1 on the page and on cards, not on `muted` or the tint, so
keep it off those.

Red text on the page (`text-foreground-destructive`, and `--input-invalid` for
an invalid field's border) is a shade darker than the red button fill so small
text clears 4.5:1 on the page and on cards. A boxed error sits on the faint
`bg-destructive/5` tint. `text-destructive` is the fill color, so keep it off
text. Red buttons take white text in both themes.

Shadows are neutral and belong to floating layers. The tokens live in
`app/styles/tailwind.css`.

### Homepage

The signed-out homepage is an ordinary page in the app's paint: the same tokens
and faces, the theme the visitor's device or setting picks, and the shared
header and footer as on About. It is all on the page background, with no filled
sections. Its h1, its section headings and their numerals are Newsreader;
everything else is the sans. Its two buttons are the app's: the green fill for
"Start cooking" and the quiet `secondary` fill for the demo, both 48px tall like
a Recipe's Add to Plan.

The hero puts the headline, the text and the buttons on the left and, from `lg`,
two phones on the right: Plan on today in front and Shopping behind it, up and
to the right with its left third covered. The pair is cut by a full-width
hairline at the hero's foot, always below the Plan's day heading and its first
two Meals. Below `lg` the pair sits under the buttons, and below 640px the Plan
stands alone, since two phones would be too small to read. The Shopping behind
is decoration, kept out of the accessibility tree; it is read as the fourth
step.

How it works is one section of four steps in the order Recipes, Plan, Staples,
Shopping: a phone, then a 28px heading and the text, all on the phone's left
edge. They are four across from 1280px, two by two from 640px, and one column on
a phone, where each phone follows its text. The text comes first in the page's
order, so a screen reader hears each picture with its own step; from 640px CSS
`order` lifts the phone above it.

Its pictures are phones drawn in CSS (`PhoneFrame` in
`app/components/phone-frame.tsx`): a rounded card-colored outline with the
page's background inside, no notch and no brand marks. Each screen is laid out
at 390 by 844 at the app's own sizes and scaled as a whole by `--phone-scale`,
so at the default text size it never reflows (the frame is in pixels, the text
in rem). The slot around a screen takes its scaled size, so the outline fits the
screen with no gap. A picture is one image to a screen reader, named for what it
shows, and nothing in it takes focus (`inert`).

The scale steps live in `phoneScales`, one set for the hero's pair and one for
the steps. A phone is as wide as its column allows, up to a cap of 0.86 (347px
wide, about 740px tall), past which it would only make its row taller than a
screen: from 1024px to 1279px a step's phone sits at that cap in a wider column.
No text inside renders under 8px from 640px up. Every step is a `min-[…]` width:
Tailwind orders those before its named breakpoints, so a set that mixed `lg:`
with `min-[1280px]:` would let `lg:` win at 1280px.

The screens themselves (`app/components/homepage-phones.tsx`) copy today's phone
screens: Plan on today (breakfast, lunch and a snack, cut through the snack), a
Recipe without a photo, Plan on the coming Saturday with a Meal's menu open,
Staples, and Shopping. The real screens switch layout on the viewport, so the
copies take the phone's classes directly (`text-dish`, `text-ingredient`, the
check circle, `chipClassName`, `buttonVariants`, the Staple row's classes), or
use the real component where it has no `phone:` layout of its own
(`RecipeFacts`), and must follow a screen when it changes. They leave out the
tab bar, since the text with each phone names its tab. Their days come from the
visitor's own today (`app/utils/homepage-plan-days.ts`), sent by the loader, so
the server and the browser draw the same week.

## Layout and surfaces

Use an 8px spacing rhythm:

- 8–12px within a small group
- 24–32px between groups
- 48–64px between major sections
- 16px page-top padding in app screens

From 768px the tabs and the screens pushed from them sit in one of three
columns, each with 32px of padding a side (`app/styles/tailwind.css`):

- Wide, 1080px (`container-grid`): Recipes and Menus
- Reading, 880px (`container-content`): Plan, a Recipe and Staples
- Form, 672px (`container-form`): a Menu, the edit and New screens, Import,
  Shopping and Settings

Below 768px those screens are the page's width, except Shopping, which stops at
480px, and the form screens other than Shopping and Settings, which stop at
672px. A printed page follows the same widths, so Shopping and Settings print in
the form column only on a page 768px wide or more. Joining a Household, the
screen for someone with no Household, and the offline and error screens use the
full `container`, and the signed-out screens keep their own column. Marketing
content is 960px (the homepage uses the full 1400px `container`).

Rows line up on the page's edges. What leads a row (a checkbox, a cooked circle,
a step number, a small label, the first icon of a row of icons, the text of a
Recipe's ingredient on a phone) starts on the content edge, and the dots, trash
and cart glyphs that end a row end on it. A 44px tap area reaches into the page
gutter with a negative margin rather than pushing its glyph in. Inside a row,
titles share one edge past the leading glyph, and a heading's chevron trails the
heading. A page title has no rule under it.

Plan's day on a phone puts its cooked circles at the other end: each dish row
starts with the dish name on the content edge and ends with the circle, its
glyph on the right content edge. A dish name is a link to its Recipe and the row
does not check off, so the name leads, as a Recipe's title does in its list, and
the circle sits under the thumb. Shopping's whole row checks, so its circle
leads.

Static groups use either a flat divided list or a quiet `bg-muted/40 rounded-lg`
inset with no shadow. Inline controls use at most an 8px radius. Twelve-pixel
radii and shadows are for floating layers.

Empty states sit flat on the page with a serif heading, one short explanation,
and one clear action: quiet insets or plain muted text, not feature grids,
illustrations, or congratulatory copy.

## Controls

Use the shared controls in `app/components/ui/` rather than styling a button for
each screen:

- **Button and Input** are 44px tall wherever a finger taps them. A control may
  drop below 44px only under the `desktop:` variant (a wide screen with a fine
  pointer), never by width alone: a phone on its side or an iPad is wide but
  touched. Button `sm` is compact only there.
- **Button labels** are 16px on a full-size button (`default` and `lg`) and 14px
  on a small one (`sm`), at every width. A full-size button that reads as a
  small control keeps 14px with `text-sm` where it is used: the Need pill, the
  header's Log in and Sign up, a confirm sheet's two buttons, the round add
  button beside a tab's title, the two buttons of a Household invite, and
  Later's Clear checked on Shopping. A small button that is a form's own text
  action reads at 16px with `text-base`: the actions of a just-imported Recipe's
  notice, Import's buttons, the Recipe form's ingredient and step helpers, a
  Menu's Add to Plan form, and the Menu form's Add shopping line and Move to….
  `wide`, `pill` and `icon` set no size. On a phone an icon that would follow
  the label's size (`1em`) has a fixed size, and the spinner, tick and cross of
  `StatusButton` and `PendingButton` hold 14px at every width.
- **Fields.** The field helpers in `app/components/forms.tsx` carry the sizes,
  so a screen adds none. A label (`Field`, `TextareaField`, `OTPField`) is the
  small label, 13.5px semibold and muted, on its own line. A code's boxes
  (`OTPField`) are 44px tall with 20px characters, the six of a 2FA code 44px
  squares. An error line (`ErrorList`) is 13.5px in the error colour. The words
  beside a checkbox (`CheckboxField`) are 16px in ink, since they are read as
  text. A `Field` or `TextareaField` with another field helper straight after it
  keeps 16px under it; two fields side by side turn that off. The Meal editor's
  error line stays 14px.
- **Chip** is the one chip: 44px tall, fully rounded, a hairline border, and a
  green fill when pressed (`aria-pressed`). Use it for picking days, labels, and
  classification values, and for one-tap suggestions with a leading `+`. A
  control that must stay its own element in a row of chips (a native `<select>`,
  a menu trigger) takes the same look from `chipClassName`. The Recipes list's
  filters and a Recipe's Metric show a chosen chip on the tint with a green ring
  and green text (`tone="tint"`, `chipClassName(on, 'tint')`) instead of the
  fill.
- **Segmented control** picks one of two or three equal-width options with a
  neutral iOS pill (`bg-card` with a subtle shadow) that slides under the
  selection. Use tabs when it switches what the page shows, radios when it picks
  a setting, and `SegmentedLinks` when the options are routes.
- **Switch** is an iOS-style track and thumb for an on/off setting; never an
  “On”/“Off” pill.
- Previous and next use chevrons, not arrows.
- **Adding on a tab root** is one control (`TitleAddButton`) at the right end of
  the big serif title's row. Its label says what it adds (“New Recipe”, “New
  Menu”, “Add Staple”, “Add Meal to Thursday, Nov 19”). It is a round green +,
  44px, on Staples at every width, on Recipes and Menus below 640px and on Plan
  below 768px. From 640px Recipes and Menus widen it to a filled button with its
  words, “New Recipe” with a chevron (it opens Import and Write a Recipe) and
  “New Menu”. From 768px Plan's title row ends with the week instead, and each
  day has its own Add Meal (see Plan). On a phone, while Staples' search row is
  pinned, the row ends with a second + of the same name (see Staples). Shopping
  adds from its floating “Add an item” pill on a phone and from a row at the top
  of its list wider (see Shopping).

## Sheets and deleting

- A bottom sheet is for anything you type or pick in; a dropdown menu is a short
  list of actions. Every sheet has the same anatomy (`BottomSheet`): a grabber,
  a Newsreader title on the left, a round Close button on the right (a 44px
  target), and an optional one-line description under the title. It covers the
  tab bar over a dim scrim, clears the home indicator, and closes by a pull
  down, the scrim, Escape or Close. Off a phone it is a centered dialog. A
  sheet's primary action is full width at the bottom. It renders on the page
  body, takes focus while open and gives it back after, unless focus has moved
  on in the meantime. A sheet leaves showing what it showed; what was typed or
  picked clears on the next open.
- A phone is below `sm`, or a finger on a screen no taller than 500px (a phone
  on its side). On a phone nothing you type or pick in is a popover or a panel
  that opens in place: Add Meal, Add a Recipe to a Meal, Edit details, Edit
  item, Scale, From Plan, Add to Plan and Link recipe open as sheets
  (`opensAsSheet`, read when they open). Wider screens keep their popover or
  inline panel.
- A Delete in a menu or behind a swipe is red from the start. Shopping and
  Staples rows swipe left to show theirs; the swipe locks to one axis, so a
  vertical drag still scrolls. A Staple row with a mouse shows a trash button
  instead; with a keyboard or VoiceOver its Delete is the next stop after Need,
  and the row slides open while it has focus.
- A delete that can be undone (a Meal, a Recipe in a Meal, a Shopping item,
  Clear checked, deleting a Staple) happens at once with an Undo toast at the
  bottom, above the tab bar; every other toast stays at the top, below whatever
  is pinned there (a pushed page's nav bar, the pinned rows of a phone's Plan,
  Recipes and Staples). A deleted row, Staple or Meal closes its gap and Undo
  opens it again; Clear checked goes at once. The delete is saved at once and
  Undo puts back what it removed. Opening a sheet closes the Undo toast, so it
  never sits over a sheet.
- A delete that cannot be undone (Recipe, Menu, account, passkey, removing a
  member, leaving the Household, disabling 2FA) opens a confirm sheet
  (`ConfirmSheet`): the question as the title, one line on what is lost, a
  full-width red button, and Cancel under it, which has focus. Leaving an edit
  screen with changes asks the same way: “Discard changes?”, a red Discard
  Changes, and Keep Editing in Cancel's place.

## Navigation

On phones (`< md`), floating navigation chrome uses warm-vellum Liquid Glass
(`qm-glass` in `app/styles/tailwind.css`): translucent paper/stone with
`backdrop-filter: blur(24px) saturate(185%)`, a single subtle hairline border, a
soft ambient shadow with a subtle inner top sheen, soft multi-stop scroll-edge
fades replacing hard 1px borders, and an automatic solid fallback under
`prefers-reduced-transparency: reduce` (plus higher-contrast borders under
`prefers-contrast: more`). The desktop header and tab-root status bar strip
remain opaque.

Mobile has four tabs inside a centered floating 60px pill
(`data-bottom-nav-pill`) with a borderless, subtly tinted sliding inner lens
(`data-bottom-nav-lens`, critically damped ease-out) that responds on
pointer-down and supports horizontal drag-scrubbing across tabs: Recipes, Plan,
Shopping and Settings. Their order lives in `navItems`
(`app/components/bottom-nav.tsx`) alone. Staples sits beside Shopping behind the
Shopping | Staples switch, just as Menus sits beside Recipes. Settings is drawn
as the user's initial in a ring, filled when it is the tab showing. The active
tab uses green text and a semibold label. A small green dot on the Shopping icon
appears when Shopping changes anywhere other than the open Shopping page
(another member, another device, or an add from Recipes, Staples or Plan), and
clears when you open Shopping. Each tab remembers the last page it showed, and a
tap on the tab showing goes back to its own page (its current sub-root for
Recipes | Menus and Shopping | Staples).

On a phone a tab's own page (Recipes, Menus, Staples, Plan, Shopping, Settings)
has no brand row: its title is the top of the page, and in the iOS app the
status bar strip takes the page's color. A demo visitor's banner keeps its own
row above the title. A signed-in page of no tab (Support, a page not found)
keeps the brand row without the avatar, since Settings is a tab. Signed out, the
brand row keeps the logo and Log in or Sign up.

Pushed pages (Recipe detail, edit, new and Import; Menu detail, edit and new;
Settings' pages; Upgrade) show floating glass capsules pinned at the top on
phones, under the status bar in the iOS app with a soft top scroll-edge fade: a
green `‹ Parent` capsule on the left, and a bare centered title that fades in
(150ms opacity, instant with reduced motion) once the page's big serif h1 has
scrolled under the bar. The page declares its parent in its route `handle`
(`nav`, rules in `app/utils/nav-back.ts`); a tab's own page inside a layout that
declares one (Settings) declares `nav: null`. Back undoes the last move: it pops
history to the page that opened this one, stepping over the form that led there.
That page can be the parent, a Recipe's Menu, a linked Recipe, or another tab
(the Plan behind tonight's Recipe, labelled “‹ Plan”). A page the tab bar
restored goes back down its own stack, past the other tabs. With nothing to
return to (a deep link, a cold start) Back opens the parent in the page's place.
Settings' pages go back to Settings, or to another tab's page that opened one
directly, and Upgrade to whatever page opened it. Pages do not add their own
“Back to…”, arrow or Cancel links.

A pushed page may put its own buttons at the right of the bar on a phone,
grouped in one glass capsule: a Recipe's Favorite, Save to try and dots, and a
Menu's Share and Edit, ink icons with a green filled heart for a favorite. The
route's handle names them (`navActions`) and the bar draws them from the route's
loader data, so they come with the server's HTML and the page's first frame.
What they send goes through the page's own fetchers (a fetcher answers an error
at the route it was made in, and the bar is the root's), and the page says
whether there are cooking checks to reset. An edit screen's route names none.
The bar needs the loader's data and the page on screen (it registers with
`useNavBarActions`), so a page that failed to load, a loader that fails on a
later navigation, and an error after load (a favorite tapped on a Recipe deleted
meanwhile) show none. Wider screens show the page's own row instead. Beside them
the small title takes the room between Back and the buttons rather than the
bar's centre. Focusing Back or a button in the bar never scrolls the page: what
can take focus in the page has a scroll margin that clears the bar, rather than
the page having a scroll padding. A textarea is the exception, since Chromium
scrolls it by its caret and leaves out the margin: while one in the page has
focus, the page takes the padding too, so a step field partly under the bar
comes out below it.

Edit screens (Recipe edit and new, Menu edit and new) put Cancel on the left of
the bar and Save on the right (green, semibold, dimmed while disabled, a spinner
while saving), shown only while the form is on screen. The form has no Save bar
of its own, and Return in its fields does not save (a Recipe's or a new Menu's
title still does); Delete stays at the end of the form. Each pushed page has
exactly one h1, its big title. Toasts open below the bar.

With a mouse on a wide screen (`desktop:`) the same Cancel and Save end the
title's row as two 36px buttons, Cancel on the quiet `secondary` fill and Save
on the green fill, Save's edge on the column's. There is still one of each, in
the bar: from `desktop:` the bar leaves the header's flow and lies over the
page's title row, clear while the page is at its top, so the page's own h1 shows
through. Once the page scrolls the row turns opaque, draws the title in the h1's
place (generated content, hidden from assistive tech) and takes a hairline, so
the title, Cancel and Save stay pinned under the header. The row's foot is the
bar's, so focus, scroll margins, the scroll to a Save's first error and toasts
all clear it. Its display goes through `wide:` as well, since `desktop:` reaches
print, and the bar stays off paper.

Edit screens hide the tab bar, as an iOS edit screen does, from the server's
first paint (Import keeps it). Cancel and Save are the ways out, and anything
that sits above the tab bar elsewhere sits above the home indicator here.
Leaving with changes by Cancel, the edge swipe or a link asks first; a form
nobody changed never asks. A Save that finds errors shows each one at what it is
about (a row's under the row, a list's under its section heading), scrolls the
first into view below the bar, opening its section, and focuses it. A saved edit
screen leaves as if dismissed: it pops back to the page that opened it, a new
Recipe or Menu takes its form's place, and a Delete lands on the list with none
of the deleted item's pages directly behind it. Going back to a Recipe or Menu
that is gone or has left the Household, from anywhere in the history (a page the
browser kept is loaded again), opens its list in that entry's place; a link to
one still says it is not found. A Save that cannot go through (offline, a linked
sub-Recipe deleted meanwhile) keeps the form and its edits and says why. A
reload or a closed tab with changes asks the browser first (not in the iOS app,
whose web view shows no prompt).

In the iOS app every push into a pushed page slides in from the right (320ms,
the old page receding a quarter), and Back, Cancel and an edit screen's leave
after Save or Delete slide back; tab switches and the system's edge swipe add
none, and reduced motion turns it off. A link to a pushed page is a `PushLink`
(`app/components/push-link.tsx`); a plain `Link` there opens without the slide.
Outside the app pushes do not slide (the Recipe and Menu cards cross-fade).

On desktop, keep the same information hierarchy and give content more width; do
not add extra product destinations just because space exists. The desktop header
keeps its brand row, its links and the avatar that opens Settings on every page.
Its links and the browser's Back do the nav bar's job there, so on a desktop
(wide, with a mouse: the `desktop:` variant) only an edit screen keeps the nav
bar, as its title row (see above). A touch screen from 768px (an iPad, a
sideways phone) is as wide but has no browser Back, so it keeps the bar on every
pushed page, as the header's second row. From 768px the bar's ends sit on the
page's column, which each pushed route names in its handle (`navColumn`: the
form column, the reading column, or Upgrade's), so Back's chevron, Cancel and
Save line up with the page under them.

## Imagery

A Recipe thumbnail in a picker, the Menu form or a Menu's Recipe row
(`RecipeThumb`) shows its photo. Without one it shows the deterministic
warm-gradient monogram from `recipe-placeholder.ts` on a phone and a plain
`muted` square on a screen 768px or wider; a printed page keeps the monogram. A
Recipes card or row never shows the monogram: a phone's row without a photo
shows nothing there, and a desktop card keeps a plain slot (see Recipes below).
On a phone, a Dinner on Plan shows its first Recipe's photo full width, 152px
tall, above its dishes, and the Plan picker puts a Recipe's photo at the end of
its row and shows none for a Recipe without one. Other Meals, and the desktop
agenda, are text only.

Typical square thumbnail sizes:

- 52px at the end of a Recipe row on a phone; a desktop card puts the photo on
  top
- 36–40px in pickers
- 44px at the start of a Menu's Recipe row

On a phone a Recipe's photo runs edge to edge, 244px tall, under the nav bar; a
Recipe without one starts with its title. Desktop shows it beside the title.
Thumbnails beside visible titles are decorative (`alt=""`), and so is a
monogram's letter, which a screen reader skips. Shopping, Staples, Menus,
settings, and forms stay text-first; an upload preview is the exception.

Menus are intentionally imageless. Do not restore the old fixed Menu
placeholder.

## Motion and accessibility

- Animate transform and opacity only, usually 150–300ms. A switch track and a
  selected label may change color as their thumb or pill moves, and a Shopping
  check's tick draws in from the left (a 150ms `clip-path`). The one change of
  size is a row closing its gap (`RowCollapse`): height and opacity together,
  200ms `--ease-exit`, and opacity only under reduced motion. A deleted row
  closes this way, and so does a Shopping row its check moves, which then opens
  in its new place.
- Respect `prefers-reduced-motion`; behavior must not depend on animation.
- Haptics (iOS app only, `haptic()` in `app/utils/shell-bridge.ts`) follow the
  native control, once per tap, never on load or a refresh: `selection` for a
  tab, a switch, a new segment, ticking or unticking a Shopping item, an
  ingredient or a step, a swipe that turns Plan's week or steps its day, and
  unmarking cooked; `success` for Mark cooked, a Save the server took, and an
  import; `medium` for a delete with Undo; `warning` when a confirm sheet asks.
- Keep visible focus, semantic landmarks, labelled icon buttons, and reachable
  reorder controls.
- Hover is polish. Every action must work by tap and keyboard. Tooltips are for
  a mouse: they never open on a touch screen or in the iOS app.
- Test realistic long Recipe titles, Menu notes, ingredients, and translated or
  custom labels at phone and desktop widths.

## Building a new surface

Start with the nearest existing surface and these defaults:

- one Newsreader page title
- Schibsted Grotesk 16px body
- flat rows with `divide-border/40`
- a quiet inset only when grouping needs containment
- green actions, hairline borders, 8px inline radii
- shadow elevation only for overlays
- one primary action and secondary actions hidden until useful

If a new pattern needs a long explanation here, first ask whether it belongs in
the component itself or whether the UI can be simpler.
