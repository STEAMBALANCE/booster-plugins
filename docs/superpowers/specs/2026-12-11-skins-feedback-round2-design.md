# booster-skins: second round of colleague feedback (design)

Date: 2026-12-11. Package: `packages/booster-skins`. Ships in the next dev build.

## Intent

Colleagues tested dev build 1.0.22 on the live Steam market and reported two bugs and four wishes. The goal is for our price badges to appear only where Steam itself shows a price, and to appear quickly. We also add the requested filter, the 3D inspect for stickers and patches, and the "cheaper" pills on the market home.

## Decisions taken with the user

- **Non-ruble Steam prices.** Keep the current behaviour: if Steam shows a row price in a non-ruble currency (e.g. USD on the market home), the badge is still shown. "Bug 1" in that part stays as is.
- **Item page.** Keep the current behaviour: our lots are shown even when they cost more than Steam's.
- **The filter checkbox.** It hides rows without our offer on the client. There is no backend catalog.

## Changes

1. **Search suggestions (bug 2).**
   - Root cause: Steam's search-box suggestion dropdown renders `a[href*="/market/listings/"]` items with no price. The search page treats them as rows, finds no Steam price ("not comparable") and shows our badge.
   - Fix:
     - Never decorate a link inside / containing `[role="option"]` or `[role="listbox"]`.
     - Do not decorate any row without a readable Steam price element.
2. **Preloader right away.**
   - A skeleton appears as soon as a row with a not-yet-answered name is seen, including inside the 3 s request floor.
   - The floor only throttles re-requests of names already asked for (in flight / failed). New names are requested immediately.
   - Effect: badges on first entry come about 1–1.5 s after the rows instead of about 4.5 s.
3. **3D inspect for stickers and patches.**
   - Commodity pages (stickers, patches, cases) use the cloned sell-order block, which has no 3D button.
   - Add the existing «3D» button there for the cheapest lot when `inspectItemForLot` accepts it. Sticker/patch lots already carry `inspect_link`; cases have none, so they get no button.
4. **"Цена ниже" pills on the market home.**
   - Static pills under the CS2 (730) and Dota 2 (570) tiles in the "filter by game" block, per the design: green pill, SteamBooster logo, «· ЦЕНА НИЖЕ», a small notch pointing up at the tile.
   - Found structurally by the tile link's appid, not by localized text.
   - Not clickable separately: a click goes through to the tile.
5. **"Скины от Steam Booster" checkbox on `/market/search`.**
   - Placed next to Steam's sort dropdown, styled like Steam's own checkbox.
   - When on:
     - Rows whose summary is answered and that have no badge are hidden.
     - Rows still loading stay visible with the skeleton.
     - Steam's infinite scroll keeps loading as rows disappear.
   - The state persists in `localStorage`.

## Non-goals

- Currency conversion.
- A backend catalog.
- Hiding pricier lots on item pages.

## Left to the builder

- Exact DOM anchors for the sort dropdown and the game tiles (found structurally, with tests on fixtures).
- Pill CSS.
- Whether the infinite scroll needs a nudge when every loaded row is hidden.

## Follow-up after review and live testing (2026-12-12)

Recorded deviations from the text above (accepted as built):

- **Checkbox.** Label «Только предметы от SteamBooster». A green bar at the top of the left filter panel, under «Фильтры». The compact pill next to the sort dropdown is only a fallback for a narrow window without the panel.
- **Commodity 3D.** The «3D» button sits on the item preview image, not after our Buy button in the cloned orders block.

Changes made after the second round of feedback:

- **Filter and Steam's infinite scroll.** Steam loads the next page when its load-more trigger (the element after the last row) comes near the viewport, and re-checks it after each page it renders. Hiding rows broke that both ways. With "price ascending" the rows flashed in, got hidden, and the market was paged through without end (blinking). With a price filter («от 3 ₽») the list stayed stuck at a few rows. Now, while the filter is on:
  - every row without our badge is hidden at once (rows still loading included), through a container attribute and CSS, so nothing flashes;
  - a status block after the rows says «Ищем предметы SteamBooster…»; the checkbox shows a spinner meanwhile;
  - the page nudges Steam for the next page when the trigger is on screen and nothing is loading;
  - after `AUTO_SCAN_ROWS` (150) rows without a new row of ours the trigger is held (`display: none`), and the block says nothing more was found, with «Искать дальше»;
  - the filter applies only while the checkbox is on screen, and the checkbox appears only when the results hold CS2 / Dota 2 rows.
- **Loading pill on failure.** A row whose request failed keeps its pill while the one automatic retry is pending (as the plan said); it drops after the retry fails too.
- **Home pills.** The pill takes clicks (it sits inside the tile link). Until availability is confirmed each tile shows a loading pill.
- **Availability.** A successful answer is remembered in localStorage for 10 minutes. The search page and the home pills no longer wait for it: their loading state goes up at once and is taken back if the service is unavailable.
- **Hydration.** Steam hard-loads the market as server-rendered React. Nothing is inserted into its markup before React has claimed it (React error #418 otherwise, and React re-renders the whole page). See `lib/hydration.ts`.
- **Search-box suggestions.** The dropdown under «Начать новый поиск...» shows «от … ₽» on each CS2 / Dota 2 suggestion we have lots for, on every market page (`pages/suggestions.ts`). Steam shows no price there, so the badge is always shown. A Dota 2 slug is the hash name itself. A CS2 slug is a bucket group id and Steam's suggestion data has no English name, so the page asks Steam's own search for the same text (`/market/actions?q=Search`, one same-origin request, ~300 ms) and maps bucket ids to exact names. A bucket that search does not return gets no badge. The search page's own passes leave the dropdown alone.
- **Second review.**
  - "Unavailable" is remembered across documents for the retry floor (60 s), so a hard load right after shows no loading state it would take back.
  - The watcher decorates rows that came after the first run gave up, once React owns them.
  - A failed map load still settles the run (the filter is not stuck on «searching»).
  - The checkbox stays while Steam swaps the list.
  - Unavailability is taken back even when no request waited for it.
  - A held trigger is released before it is checked for visibility.
  - Teardown leaves a newer mount's checkbox alone.
