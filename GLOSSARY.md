# Quartermaster

Quartermaster helps one household choose, plan, shop for, and prepare food while
keeping reusable cooking knowledge distinct from scheduled events and current
shopping state.

## Cooking and planning

**Recipe**: One canonical set of ingredients and instructions for preparing
food.

**Menu**: A reusable household collection of ordered Recipe and note cards
intended to be served together. _Avoid_: Recipe Pack, Collection

**Meal**: One scheduled Plan entry containing Recipe items, a Menu snapshot, or
generic text. _Avoid_: Meal slot, Plan row

**Plan**: The household's week-by-week schedule of Meals. _Avoid_: Meal plan,
calendar

**Menu snapshot**: The stable copy of a Menu's structure, notes, display
identity, and quantities held by a planned Meal.

**Scale multiplier**: A positive factor applied to one Recipe's stored
ingredient batch when its yield is not known reliably. _Avoid_: Servings when
yield is unknown

**Target yield**: The intended output amount for a Recipe whose numeric yield
and yield label are explicitly known.

**Recipe classification**: Optional household vocabulary assigned to a Recipe
across Cuisine, Season, and Course. A Recipe may have several values in each
dimension and remains complete without any classification. _Avoid_: Tag,
category

**Cuisine**: A household's description of a Recipe's culinary tradition or
style.

**Season**: A household's description of when a Recipe is especially relevant;
Year-round means it is not tied to one season.

**Course**: A household's description of a Recipe's role in a Meal, such as Main
or Side.

**To try**: A household bookmark for a Recipe saved to cook later. Toggling uses
**Save to try** / **Saved to try** (a bookmark icon). Marking a planned Meal
cooked clears it automatically. _Avoid_: Wishlist, saved for later, bookmark
list

## Shopping and availability

**Shopping**: The household's one list of rows to buy, kept in two horizons:
Next shop and Later. _Avoid_: Shopping List, Shop, cart

**Next shop**: The Shopping rows meant for the coming trip. _Avoid_: current
list, active list

**Later**: The Shopping rows kept aside for a future trip so they stay out of
the Next shop. _Avoid_: saved for later, backlog

**Shopping demand**: The deterministic ingredient and note-line requirements
calculated from accepted Meal inputs before household availability or
current-list state is applied.

**Shopping contribution**: One Meal's current generated share of Shopping
demand, retained separately from manual Shopping rows. _Avoid_: Shopping event,
purchase history

**Staple**: A canonical household ingredient normally assumed available and
omitted from generated Shopping demand. A household keeps its Staples as a
quick-add list: adding one from its row puts it on the Next shop. _Avoid_: Out,
available, running low, pantry item

## People

**Household**: The group of users who share one set of Recipes, Menus, a Plan,
Staples, and Shopping. Everything a user saves belongs to their Household, not
to them. _Avoid_: account, family, team

**Demo**: A visitor's own copy of a sample Household that they can use without
signing up. It is deleted a couple of hours after it starts. _Avoid_: guest
account, trial

## Surfaces

**Web app**: Quartermaster opened in a browser, including the Home Screen
install from Safari. _Avoid_: Website, PWA, web version

**iOS app**: Quartermaster as a small native iOS shell, distributed through
TestFlight. It presents the Web app and adds share-sheet import, and it sells
and advertises nothing. _Avoid_: Shell, wrapper, native app
