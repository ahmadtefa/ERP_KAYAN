# Arabic RTL screenshot baselines

These are 1440×900 synthetic widget-test renders, reviewed from the current
screens, not copied from the older `869d767` design screenshots. The renders
use Flutter 3.47.6 on Ubuntu 24.04, the bundled IBM Plex Arabic fonts, the
Flutter SDK Material icon font, and a decoded local logo. The test verifies
representative fixture values and that the active navigation item is visible.
It does not exercise a live backend, Windows rendering, PDFs, or licensing.

The files were reconstructed losslessly from the diagnostic check runs for
commit `8ea5244`. Before storing them, their decoded RGBA SHA-256 values were
checked against the hashes calculated on the runners:

| File | SHA-256 of 1440×900 RGBA pixels |
| --- | --- |
| dashboard_ar.png | `414713ca51e47696ede738979181ecd6f8c91c5ebcc63b1ff8e220489741ecaf` |
| customers_ar.png | `46ed6ceb83420fdf06f738bf8fb0a136a72254fc56cb74de154e0e306a2a764c` |
| sales_invoices_ar.png | `f43633ac135b553f00384bbc6fe5877ba299c470583687d07498d5f71140b7fc` |

A change to fonts, rendering engine, platform, layout or fixtures can change
these pixels. Review full-resolution before/after images and the associated
behaviour before changing a baseline; never update it just to make CI pass.

## Order navigation addition — 0a5bcc0

The independently rendered check runs on `0a5bcc0` were reconstructed
losslessly and reviewed against the previous images. Dashboard and customer
screens differ only in the sidebar scrollbar thumb (160 pixels each); the
sales invoice screenshot changes the sidebar scroll position to keep the
selected invoice and the new sales-order entry visible. The invoice body and
fixture values remain unchanged. This review does not verify order operations,
Windows rendering, backend integration, or product readiness.

| File | SHA-256 of updated 1440×900 RGBA pixels |
| --- | --- |
| dashboard_ar.png | `5398be343a40c369d41608e219b8d8f10f5290a4fc50a44fcf51a93697c1ccc3` |
| customers_ar.png | `bdcbfd05f9e28b4e105e3e9f378e6de1d008ed380ca097c8cc3ae3a79c13c1f4` |
| sales_invoices_ar.png | `2891d330457dfae15144cbea9443ee9ce994144d9064ab6f4bb2dedda3a2a567` |

## Additional Home shortcut — 6993250

The independent full-resolution synthetic renders from [run 41836178565](https://github.com/ahmadtefa/ERP_KAYAN/actions/runs/41836178565) were reconstructed losslessly and reviewed against the prior baselines. Each image changes exactly 132 pixels within x=165–182, y=23–37: the added Home icon. The sidebar dashboard entry and the rest of each image remain pixel-identical. This review does not establish product approval, live backend integration, or Windows rendering. The Home navigation widget test remains the behavioral check.

| File | SHA-256 of updated 1440×900 RGBA pixels |
| --- | --- |
| dashboard_ar.png | `e9b3c65c1c8c3cfdd20a6950e3617965c7e564e4e4b9c02ca950c0831c8f2669` |
| customers_ar.png | `6486fff6ea6c1053988fb13dc2725a413480aa17bea786201b3d0f4ecdcb5164` |
| sales_invoices_ar.png | `2eb540e2d12bf4ed5eb9af8b0a8e1834eac820e1065601fc7efe8dd73ef6bc27` |

## Invoice-list refresh action — a717d43

The sales-invoice screenshot was reviewed against the failed render. Its changed
header region shows the new manual refresh button and the corresponding shift of
the new-invoice button; the table, navigation, and remaining screen are
unchanged. The dashboard and customer baselines remain unchanged.

| File | SHA-256 of updated 1440×900 RGBA pixels |
| --- | --- |
| sales_invoices_ar.png | `daf92fd3ce55dc6c01c8f93852e4d2d7d5bf36d42d4b7510a73e63a899e4f00e` |

## Inventory navigation — d2cbf1d

`d2cbf1d` added nine entries to the sidebar (stock documents, inventory reports,
storage locations, warehouses, item thresholds, batches, stock takes, write-offs
and storage-location permissions), which grew the navigation list from 27 to 36
items. The baselines were never re-rendered after that change, so the screenshot
job failed on dashboard and customers with a 502-pixel difference.

The failed renders were reconstructed losslessly from the diagnostic check run
for `f6ae4591` and compared to the previous baselines. In both images all 502
differing pixels fall inside x=1192–1197, y=357–441: a six-pixel-wide vertical
strip on the border of the navigation rail. That is the scrollbar thumb. The
thumb no longer reaches the same y range because the navigation list is now
longer, so those pixels show the rail background instead of the thumb. Every
other pixel — the whole screen body, the figures, and the rest of the rail — is
identical.

`sales_invoices_ar.png` passes with the previous baseline and was left alone.

| File | SHA-256 of updated 1440×900 RGBA pixels |
| --- | --- |
| dashboard_ar.png | `d5048ef08fe9ba1a6bd074834b54feced5cb6d43a9ba839b36dfe09d37955b5b` |
| customers_ar.png | `793f033a2e9b7cc2f54e6012cd46fc60dca7a8a88185fd4ab064785a3743f238` |

Every pixel outside the navigation scrollbar thumb is unchanged from the
previous baselines; this review does not verify order operations, Windows
rendering, backend integration, or product readiness.

## Sales invoice rail after inventory navigation — 163aeed

`d2cbf1d` added nine inventory entries to the sidebar, growing the navigation
list from 27 to 36 items. The dashboard and customer baselines were re-reviewed
for that change, but `sales_invoices_ar.png` was not: a review comment in the
previous section states it "passes with the previous baseline and was left
alone", and the dated entry above it (`f49b42a`) predates `d2cbf1d`. It no
longer matched. The failure is 22034 pixels (1.70%).

The render was reconstructed losslessly from the check-run annotation chunks of
commit `163aeed` and verified against the runner's own report: the decoded
1440×900 RGBA SHA-256 is `918cda0f00083ee4a5881e960d35d93bdf7da336ee9cb6f193f408a758af410a`,
byte-identical to the `KAYANMETA` line emitted on the runner. Every one of the
22034 differing pixels lies inside the navigation rail (x≥1188). The invoice
body, the header, the table, and every fixture value are pixel-identical —
this is the sidebar moving because it holds nine more entries, not a change to
the screen.

The previous baseline is intact and still matches its documented hash
(`daf92fd3…`); it was simply captured against the 27-entry rail.

| File | SHA-256 of updated 1440×900 RGBA pixels |
| --- | --- |
| sales_invoices_ar.png | `918cda0f00083ee4a5881e960d35d93bdf7da336ee9cb6f193f408a758af410a` |

This review does not verify order operations, Windows rendering, backend
integration, or product readiness.

## Accordion menu — commit 81364d2a

The sidebar became an exclusive accordion: eight section headings, only the
section owning the current screen expanded, instead of every section drawn open
with the list scrolled to the selected row. All three baselines were regenerated
on CI by the `Full-resolution synthetic review` jobs of run `42863594410` and
reviewed before replacement.

The replacement was preceded by a measured review of all three screens:

| file | differing pixels | % | content area x<1191 | sidebar x>=1191 |
| --- | --- | --- | --- | --- |
| dashboard_ar.png | 18,273 | 1.41% | 0 px | 18,273 px |
| customers_ar.png | 40,154 | 3.10% | 0 px | 40,154 px |
| sales_invoices_ar.png | 41,395 | 3.19% | 0 px | 41,395 px |

Not one pixel changed outside the navigation sidebar. The eight sections, their
order and their membership are unchanged; the only structural change in
`erp_shell.dart` is how the open section is stored.

### Current hashes (1440×900 RGBA)

| File | SHA-256 |
| --- | --- |
| dashboard_ar.png | `8241304a77e76e78fe235d3e10b9b856547a82edf8456cf86404495140508346` |
| customers_ar.png | `89b1f6a14254f4121100b1bdc273af16ca76a16ddaa8b2316647a9364edd428c` |
| sales_invoices_ar.png | `f3bc1af18953028cb16d7d027b9822206ac79d33619280c6903c441f427e6fff` |

### Rolling back

The previous baselines are kept, unmodified, in `superseded/`. Each was
regenerated from the same runner and verified by pixel hash before this change:

| File | SHA-256 (superseded) |
| --- | --- |
| superseded/dashboard_ar.pre-accordion.png | `d5048ef08fe9ba1a6bd074834b54feced5cb6d43a9ba839b36dfe09d37955b5b` |
| superseded/customers_ar.pre-accordion.png | `793f033a2e9b7cc2f54e6012cd46fc60dca7a8a88185fd4ab064785a3743f238` |
| superseded/sales_invoices_ar.pre-accordion.png | `918cda0f00083ee4a5881e960d35d93bdf7da336ee9cb6f193f408a758af410a` |

To roll back, copy the three `superseded/*.pre-accordion.png` files over the
baselines. The review material for this change, including full-resolution
before/after pairs and diff maps, is in `review/goldens-3be9379b/`.

## One compact toolbar line — 2026-12-17

A customer reported that the customers screen's toolbar — search, the
classification picker, "new customer", backup, restore and the list download —
took so much room that the customer list showed a single row. `PageHeader` now
draws the title and the toolbar on one line at one compact control height
(32 px, `AppSizes.toolbarHeight`), and `CompactToolbar` holds every control in a
toolbar on every screen to that size. The customers screen's classification
strip is one row, and the rule the counts are made with moved into a tooltip
and an information dialog instead of three lines of text above the list.

Ten baselines that show a list screen changed. They were re-rendered from this
change's own tree, reviewed at full resolution, and replaced. Every differing
pixel lies in the header block — the bottom of the changed region is y=395 of 900 on
the 1500x900 images and y=234 of 720 on the 1280x720 images. The table bodies, the
figures and everything below the header are pixel-identical.

| File | Size | Changed px | Bottom of the changed region | RGBA SHA-256 |
| --- | --- | --- | --- | --- |
| export_buttons_ar.png | 1500x900 | 32,844 | y=341 | `724ddbfa2276d3764016e70b3d1e5eac4ab203985798f8368b26ca466c735275` |
| goldens/brick_orders_ar.png | 1280x720 | 23,817 | y=162 | `a4fd4176163f7442014848276065b629def89d54db9ed31592e35aebd1bd9064` |
| goldens/brick_recipes_ar.png | 1280x720 | 17,493 | y=165 | `c6b4f5f3837a7f292c2eb31d675b09c359429138ee07bf3221091b52d57a6528` |
| goldens/feed_mill_formulas_ar.png | 1280x720 | 18,060 | y=162 | `4a0f23925c32daf3f90e095841db08ec8a4ebe929f8bb533b72cf4adb184d22b` |
| goldens/feed_mill_orders_ar.png | 1280x720 | 24,048 | y=162 | `0cceafb84514442ab18c76d9e53d1728cf3503e3f589f62b8001090bb1f82124` |
| goldens/manufacturing_boms_ar.png | 1280x720 | 20,264 | y=234 | `9e3d900971b3d74c8ee9d0c3e9b3005bd508619dc30cc5c3e06e98f3b1f94a49` |
| goldens/manufacturing_orders_ar.png | 1280x720 | 22,594 | y=162 | `1ee9eebc51cd1d00577121c002f6cdf631f1a2e9156e0dd89da2520ce330681d` |
| item_profit_report.png | 1500x900 | 57,692 | y=383 | `9c8df7ec55d899dba1ea4eb8dcafc44496937bd824ac8bf451e347b02f48170c` |
| item_reports_item-card.png | 1500x900 | 47,516 | y=395 | `c5e3eedebb6bed10a167ea7ae0a5365cafeedb1828701c22a53f01aed02f9476` |
| item_reports_item-movement.png | 1500x900 | 44,638 | y=364 | `4bf843bdd80df8319aa1f326e72cc514f37ee53aaccafeeb6a0367e52ee0ea33` |

The three section baselines under `goldens/` that the CI job re-renders with
`--update-goldens` (dashboard, customers, sales invoices) were already out of
date before this change and are regenerated on every run; they were left
untouched here.

This review does not verify Windows rendering, the live backend, or product
readiness.
