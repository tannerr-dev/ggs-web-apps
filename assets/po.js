"use strict";
/* ============================================================
   Purchase-order helpers shared by open_po_analysis.html and po_history_analysis.html.
   Load after assets/lib.js:
       <script src="./assets/lib.js"></script>
       <script src="./assets/po.js"></script>

   UNITS: qty_* columns are base units (each/pair). Cost per base unit = unit_total ÷ qty_ordered,
   so value on order = qty_remaining × that (works for DZ, BX, CS, EA… alike).
   ============================================================ */

/* Version stamped on parsed PO models. Both PO pages cache the parsed Open PO file in the same
   IndexedDB ("openPoDash", record "open"), so loading it on either page shows it on both.
   Bump when a model's shape changes; older caches are then ignored and the file must be reloaded.
   2: arrival dates use line_expected_date only. */
const PO_MODEL_VERSION = 2;
const COST_OUTLIER_RATIO = 10;         // cost/each ≥10× the item's reference cost = likely a per-case price entered per each
const COST_OUTLIER_MIN_EXCESS = 1000;  // ...and only when it overstates the line by ≥ $1,000 (skips small service charges like screen-print setups)

// Cost per each: 3 decimals under $1 (e.g. "$0.022"), else cents.
const formatCost = value => !isFinite(value) ? "—" : value < 1 ? "$" + value.toFixed(3) : "$" + centsFormat.format(value);
// Remaining qty in the line's own unit of measure, e.g. 288 pairs on a DZ line → "24 DZ".
const uomQtyText = line => `${twoDecimalFormat.format(line.qtyRemaining / line.unitSize)} ${line.uom}`;

/* ---------- parsing ---------- */

// Cost per base unit. unit_total = unit_quantity × unit_price covers the whole qty_ordered,
// so dividing by qty_ordered is right whatever the UOM / pricing unit is.
function unitCostOf(field) {
    const qtyOrdered = parseNumber(field("qty_ordered")), unitTotal = parseNumber(field("unit_total"));
    if (qtyOrdered > 0 && isFinite(unitTotal)) return unitTotal / qtyOrdered;
    const price = parseNumber(field("unit_price"));
    let pricingUnitSize = parseNumber(field("pricing_unit_size"));
    if (!(pricingUnitSize > 0)) pricingUnitSize = 1;
    return isFinite(price) ? price / pricingUnitSize : 0;
}
// Line expedite note + PO header note (header note only when it says something different).
function joinNotes(lineNote, headerNote) {
    const parts = [];
    if (lineNote && lineNote.trim()) parts.push(lineNote.trim());
    if (headerNote && headerNote.trim() && headerNote.trim() !== (lineNote || "").trim()) parts.push("PO header note:\n" + headerNote.trim());
    return parts.join("\n\n").slice(0, 6000);
}

/* Open PO Items → one object per open line.
   ETA (arrival date) = line_expected_date, always. Header dates are not used.
   source = "vessel" when the line is booked on a vessel receipt (a status only: the vessel's own
   date is kept for reference but doesn't change the arrival date), "line" when not, "none" when the
   line has no expected date. */
function buildOpenModel(text, fileName, fileDate) {
    const rows = [];
    const checks = { rows: 0, dropped: 0, zeroRemaining: 0, noEta: 0 };
    readCsv(text, ["po_no", "item_id", "qty_remaining"], field => {
        checks.rows++;
        const item = field("item_id").trim();
        const qtyRemaining = parseNumber(field("qty_remaining"));
        if (!item || !isFinite(qtyRemaining)) { checks.dropped++; return; }
        if (qtyRemaining <= 0) { checks.zeroRemaining++; return; }
        let unitSize = parseNumber(field("unit_size"));
        if (!(unitSize > 0)) unitSize = 1;
        const vesselDay = toDay(field("vessel_expected_date")), lineDay = toDay(field("line_expected_date"));
        const vesselNo = field("vessel_receipt_number").trim();
        const eta = lineDay;
        const source = lineDay == null ? "none" : vesselNo ? "vessel" : "line";
        if (eta == null) checks.noEta++;
        const unitCost = unitCostOf(field);
        rows.push({
            po: field("po_no").trim(), line: field("line_no").trim(), item,
            vendor: field("vendor_name").trim() || "(no vendor)", supplierId: field("supplier_id").trim() || field("vendor_name").trim(),
            orderDay: toDay(field("order_date")),
            lineShipDay: toDay(field("line_expected_ship_date")), lineDay,
            vesselNo, vesselDay,
            eta, source,
            qtyOrdered: parseNumber(field("qty_ordered")) || 0, qtyReceived: parseNumber(field("qty_received")) || 0, qtyRemaining,
            uom: field("unit_of_measure").trim() || "EA", unitSize,
            unitCost, value: qtyRemaining * unitCost,
            poType: field("po_type").trim(), location: field("location_id").trim(),
            notes: joinNotes(field("expedite_notes"), field("hdr_expedite_note"))
        });
    });
    if (!rows.length) throw new Error("No open lines found.");
    return { version: PO_MODEL_VERSION, kind: "open", fileName, fileDate, loadedAt: Date.now(), rows, checks };
}

/* ---------- styles ----------
   A "style" groups the sizes of one product. Pages with All Active Items use the real short_code;
   otherwise a size suffix is stripped from the item id: 519INT-9(L) → 519INT, GLO-079-XL → GLO-079,
   GLO-002V-2XL-3XL → GLO-002V. (That matches short_code for ~88% of active items.) */
const SIZE_SUFFIX = /-(?:\d{1,2}\((?:XXS|XS|S|M|L|XL|XXL|\dXL)\)|(?:XXS|XS|S|M|L|XL|XXL|\dXL)(?:-(?:XS|S|M|L|XL|XXL|\dXL))?)$/;
const styleFromItemId = item => item.replace(SIZE_SUFFIX, "") || item;

/* ---------- cost outliers ----------
   Some PO lines carry a per-case price entered as a per-each price, e.g. NW-M2 at $44.00/EA when
   it's $44 per case of 2,000 ($0.022/ea), which inflates that line ~2,000×.
   Reference cost per item = the HIGHER of (a) the 25th-percentile cost/each over all the rows given
   for it (needs ≥3) and (b) avgCostOf(item), e.g. the moving average cost from All Active Items.
   The median isn't used because, for NW-M2, most lines are mis-priced. A row is flagged when its
   cost/each is ≥ COST_OUTLIER_RATIO × the reference AND that overstates it by ≥ COST_OUTLIER_MIN_EXCESS.
   With fix on, flagged rows are valued at the item's typical cost (median of its unflagged rows).
   The entered cost is always kept in originalCost, so this can re-run safely.
   Sets row.costFlag ({ reference, ratio, typical } or null) and row.unitCost on every row, and
   row.value on open lines. Returns the flagged rows. */
function flagCostOutliers(rows, { avgCostOf = () => null, fix = true } = {}) {
    const pushTo = (map, key, value) => { let list = map.get(key); if (!list) { list = []; map.set(key, list); } list.push(value); };
    for (const row of rows) if (row.originalCost === undefined) row.originalCost = row.unitCost;
    const costsByItem = new Map();
    for (const row of rows) if (row.originalCost > 0) pushTo(costsByItem, row.item, row.originalCost);
    const referenceByItem = new Map();
    costsByItem.forEach((costs, item) => {
        costs.sort((a, b) => a - b);
        const lowerQuartile = costs.length >= 3 ? costs[Math.floor(costs.length * 0.25)] : null;
        const averageCost = avgCostOf(item);
        const references = [lowerQuartile, averageCost > 0 ? averageCost : null].filter(value => value != null);
        if (references.length) referenceByItem.set(item, Math.max(...references));
    });
    const flagged = [], unflaggedCosts = new Map();
    for (const row of rows) {
        const reference = referenceByItem.get(row.item);
        row.costFlag = reference && row.originalCost >= COST_OUTLIER_RATIO * reference
            && (row.originalCost - reference) * row.qtyOrdered >= COST_OUTLIER_MIN_EXCESS ? { reference, ratio: row.originalCost / reference } : null;
        if (row.costFlag) flagged.push(row);
        else if (row.originalCost > 0) pushTo(unflaggedCosts, row.item, row.originalCost);
    }
    for (const row of flagged) {
        const costs = (unflaggedCosts.get(row.item) || []).sort((a, b) => a - b);
        row.costFlag.typical = costs.length ? costs[costs.length >> 1] : row.costFlag.reference;
    }
    for (const row of rows) {
        row.unitCost = fix && row.costFlag ? row.costFlag.typical : row.originalCost;
        if ("eta" in row) row.value = row.qtyRemaining * row.unitCost;   // open lines carry a stored value
    }
    return flagged;
}
