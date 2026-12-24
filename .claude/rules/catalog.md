---
paths:
  - "convex/catalog*.ts"
  - "convex/lib/catalog*.ts"
  - "convex/attendantCatalog.ts"
  - "src/components/catalog/**"
  - "src/lib/catalog*"
---
# Catalog rules (detail: docs/architecture/catalog.md)

- Read or write an item only through the access port (`lib/catalogAccess.ts`). Never `db.query("catalogItems")` outside it.
- A catalog item's file (photo, attachment) is read or used by id only by whoever sees the item: `lib/catalogFileAccess.ts`.
- Every insert, replace, patch or delete of an item goes through `openItemWrites` (`lib/catalogItemStore.ts`) and ends with `flush`.
- Availability changes go through `stampAvailabilityChange` (`lib/catalogAvailabilityOps.ts`); the guard `catalogAvailabilityPort.test.ts` fails otherwise.
- Price shown or summed goes through `lib/catalogPrice.ts` / `priceValueText` / `productPriceText`; new reads of `priceCents` need an entry in `catalogPricePort.test.ts`.
- A file outside the catalog touches it only through an entry in `SEAMS` (`catalogSeams.test.ts`). Never import `convex/catalog*` from elsewhere.
- Catalog off = unchanged behavior: no extra read, tool, prompt block or guard. `catalogOffParity.test.ts` compares with the `main` fixture.
- `convex/attendant.ts`: keep the diff against `main` under 50 lines (a convention, measured by hand; no test enforces it). Put catalog logic in `attendantCatalog.ts`.
- Store-only behavior (orders, recommendation, pairings, profile) checks `shopExtensionOn` (`lib/catalogSettings.ts`), on the server and in the UI.
- A catalog component in an existing screen: `lazy(() => import(...))`, mounted only with `modules.catalog`, under an `ErrorBoundary` when the screen has one.
- What the attendant sees about a price the customer quoted is only `valor_citado_confere`; a reply that confirms a wrong quoted price is refused by `lib/catalogQuotedPrice.ts`.
- Money in a business field reaches the model only as `{{pN.campo.<key>}}`; render a reply with `renderReply` (`lib/catalogFieldMarker.ts`), never `renderCatalogReply` directly.
- An empty catalog tool result has the same text for "does not exist" and "management item". An empty search by name returns the visible categories once (one extra lookup), then tells the model to stop.
- Screen text names the item with `useCatalogVocab`; write phrases that do not depend on gender.
- Never put an item's name or price from management-scope items in a webhook, open audit log or model prompt.
