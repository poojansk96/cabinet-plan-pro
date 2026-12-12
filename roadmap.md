# Building unit extraction
- [x] Correct shared-plan building/number mapping within each page.
- [x] Preserve separate building and floor identities in review and import.
- [x] Test the attached floor plan through review and import (239 rows across 15 represented buildings; six regression tests passed).

# Prefinal cabinet type matching
- [x] Match complete floor-plan codes to full Unit Count names and exclude title-page columns.
- [x] Verify A1/A5, room-name rejection and ambiguous variants with regression tests; actual A1 title/floor-plan upload saved 22 rows under its full Unit Count name only.

# West Front Cabinet Count
- [x] Match unique numeric floor-plan types and Management Kitchenette to saved Unit Count names.
- [x] Verify all 32 floor-plan text cases; 30 match, two deliberately remain ambiguous. Browser upload/import of Type 27 passed with simulated AI output; 70 type-name tests passed.
- [x] Ambiguous North/South labels now use the title page (user reversed the earlier independent-pages choice).
- [x] Management Kitchenette keeps its own column; Excel type check matches by name; Costing QTY total saved value.
- [x] Floor plans that cannot name themselves (TYPE-39, TYPE-1) take the type from their title page; all 32 West Front plans match, upload test passed.
- [x] Printed labels are the minimum count on every text-layer page; skipped accessories added. Matches all 20 review corrections and 7 accessory totals for West Front; upload test passed.
