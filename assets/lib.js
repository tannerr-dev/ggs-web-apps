"use strict";
/* ============================================================
   Shared helpers for the GGS web tools (weekly_sales, sales_history, open_po_analysis, po_history_analysis …).

   Load it before the page's own script:
       <script src="./assets/lib.js"></script>
   It is a plain script, not an ES module, so pages still work when opened straight from disk
   (file://), where browsers block module imports. Everything here becomes a global.
   NOTE: a page must not re-declare any const defined here (it would be a SyntaxError).

   DAY NUMBERS: dates are integer "day numbers" = days since 1970-01-01 (UTC). That keeps
   date math as plain integer arithmetic and avoids time-zone / daylight-saving bugs.
   ============================================================ */

const DAY_MS = 864e5;   // milliseconds in a day (86,400,000)

/* ---------- formatting ----------
   formatMoney(1234.5) → "$1,235"   formatMoneyCents → "$1,234.50"   formatMoneyShort → "$1.2k" / "$1.43M"
   formatQty(1234) → "1,234"        formatQtyShort → "12.3k" / "1.20M"
   formatPercent(0.153) → "+15%"    (signed change)     formatPct(0.153) → "15%"   (plain share)
   escapeHtml() makes text safe to insert as HTML (names with & < > or quotes can't break the page). */
const wholeNumberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const twoDecimalFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const centsFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatMoney = amount => (amount < 0 ? "-$" : "$") + wholeNumberFormat.format(Math.abs(amount));
const formatMoneyCents = amount => (amount < 0 ? "-$" : "$") + centsFormat.format(Math.abs(amount));
const formatMoneyShort = amount => {
    const absolute = Math.abs(amount), prefix = amount < 0 ? "-$" : "$";
    if (absolute >= 1e6) return prefix + (absolute / 1e6).toFixed(2) + "M";
    if (absolute >= 1e4) return prefix + (absolute / 1e3).toFixed(1) + "k";
    return prefix + wholeNumberFormat.format(absolute);
};
const formatQty = value => wholeNumberFormat.format(value);
const formatQtyShort = value => {
    const absolute = Math.abs(value);
    if (absolute >= 1e6) return (value / 1e6).toFixed(2) + "M";
    if (absolute >= 1e4) return (value / 1e3).toFixed(1) + "k";
    return wholeNumberFormat.format(value);
};
const formatPercent = fraction => fraction == null || !isFinite(fraction) ? "—"
    : (fraction >= 0 ? "+" : "") + (fraction * 100).toFixed(Math.abs(fraction) < 0.1 ? 1 : 0) + "%";
const formatPct = fraction => fraction == null || !isFinite(fraction) ? "—" : (fraction * 100).toFixed(0) + "%";
const HTML_ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = text => String(text ?? "").replace(/[&<>"']/g, character => HTML_ENTITIES[character]);
const truncateText = (text, maxLength) => text.length > maxLength ? text.slice(0, maxLength - 1) + "…" : text;

/* ---------- day numbers ----------
   formatDay(day) → "Nov 16"   formatDayWithYear → "Nov 16, 2026"   formatMonth → "Nov '26"
   formatWeekday → "Mon"       isoDay → "2026-11-16"                 null days format as "—".
   monthIndexOf(day) = year × 12 + month (0-based), so consecutive months are consecutive integers. */
const dayToDate = dayNumber => new Date(dayNumber * DAY_MS);
const formatDay = day => day == null ? "—" : dayToDate(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const formatDayWithYear = day => day == null ? "—" : dayToDate(day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const formatMonth = day => { const date = dayToDate(day); return date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }) + " '" + String(date.getUTCFullYear()).slice(2); };
const formatWeekday = day => dayToDate(day).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const isoDay = day => dayToDate(day).toISOString().slice(0, 10);
const weekdayOf = day => ((day + 4) % 7 + 7) % 7;   // 0 = Sunday (1970-01-01 was a Thursday)
const monthIndexOf = day => { const date = dayToDate(day); return date.getUTCFullYear() * 12 + date.getUTCMonth(); };
const monthStartDay = monthIndex => Math.floor(Date.UTC(Math.floor(monthIndex / 12), monthIndex % 12, 1) / DAY_MS);
function todayDay() { const now = new Date(); return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS); }

/* ---------- small utilities ---------- */
const byId = id => document.getElementById(id);
const sumBy = (list, getValue) => { let total = 0; for (const entry of list) total += getValue(entry); return total; };

/* ---------- parsing ---------- */

/* Date string → day number. Accepts "7/20/2026", "7/20/26" (2-digit year → 20xx),
   "12/11/2025 12:00:00 AM" (time ignored) and ISO "2026-07-20".
   Returns null for blank or unrecognised values so callers can skip the row. */
function toDay(text) {
    if (text == null) return null;
    text = String(text).trim();
    if (!text) return null;
    let year, month, day;
    if (text.includes("/")) {
        const parts = text.split(/[\/\s]/);
        month = +parts[0]; day = +parts[1]; year = +parts[2];
        if (year < 100) year += 2000;
    } else if (/^\d{4}-\d{1,2}-\d{1,2}/.test(text)) {
        const parts = text.slice(0, 10).split("-");
        year = +parts[0]; month = +parts[1]; day = +parts[2];
    } else return null;
    if (!(year > 1990 && month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
    return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

/* Numeric/money string → number. Handles "$7.50", "1,234", and accounting negatives like "(12.00)".
   Returns NaN when it isn't a number. */
function parseNumber(text) {
    if (text == null) return NaN;
    text = String(text).trim();
    if (!text) return NaN;
    let isNegative = false;
    if (text[0] === "(" && text.endsWith(")")) { isNegative = true; text = text.slice(1, -1); }
    const value = Number(text.replace(/[$,\s]/g, ""));
    return isNegative ? -value : value;
}

/* Streaming CSV parser. Calls onRow(arrayOfStrings) once per record (the header is the first record).
   Follows the standard CSV rules: fields may be wrapped in double quotes, a quoted field can
   contain commas/newlines, and "" inside quotes means a literal quote, e.g. "FULL SOURCE, LLC.".
   It walks the text with character codes rather than split() because split can't handle
   quoted commas, and this avoids building a huge array of lines in memory. */
function parseCSV(text, onRow) {
    const QUOTE = 34, COMMA = 44, LINE_FEED = 10, CARRIAGE_RETURN = 13, BYTE_ORDER_MARK = 0xFEFF;
    const textLength = text.length;
    let position = text.charCodeAt(0) === BYTE_ORDER_MARK ? 1 : 0;   // skip a UTF-8 BOM if the export added one
    let fields = [];
    while (position < textLength) {
        let charCode = text.charCodeAt(position);
        if (charCode === QUOTE) {
            // Quoted field: jump from quote to quote with indexOf (fast), un-doubling "" as we go.
            let segmentStart = position + 1, value = "";
            for (;;) {
                const quotePosition = text.indexOf('"', segmentStart);
                if (quotePosition < 0) { value += text.slice(segmentStart); position = textLength; break; } // unterminated quote: take the rest
                value += text.slice(segmentStart, quotePosition);
                if (text.charCodeAt(quotePosition + 1) === QUOTE) { value += '"'; segmentStart = quotePosition + 2; } // "" → literal "
                else { position = quotePosition + 1; break; }                                                         // closing quote
            }
            fields.push(value);
            // ignore any stray characters between the closing quote and the next delimiter
            while (position < textLength) {
                charCode = text.charCodeAt(position);
                if (charCode === COMMA || charCode === LINE_FEED || charCode === CARRIAGE_RETURN) break;
                position++;
            }
        } else {
            // Unquoted field: read up to the next comma or line break.
            let fieldEnd = position;
            while (fieldEnd < textLength) {
                charCode = text.charCodeAt(fieldEnd);
                if (charCode === COMMA || charCode === LINE_FEED || charCode === CARRIAGE_RETURN) break;
                fieldEnd++;
            }
            fields.push(text.slice(position, fieldEnd));
            position = fieldEnd;
        }
        if (position >= textLength) { onRow(fields); return; }   // end of file without a trailing newline
        charCode = text.charCodeAt(position);
        if (charCode === COMMA) {                                 // comma → next field
            position++;
            if (position >= textLength) { fields.push(""); onRow(fields); return; }
            continue;
        }
        // \r\n or \n → end of record
        if (charCode === CARRIAGE_RETURN && text.charCodeAt(position + 1) === LINE_FEED) position += 2; else position++;
        onRow(fields);
        fields = [];
    }
}

/* Header names are compared lower-cased with spaces/hyphens as underscores, so exports that say
   "qty remaining" or "Qty-Remaining" match "qty_remaining". */
const normalizeColumnName = name => name.trim().toLowerCase().replace(/[\s-]+/g, "_");

/* Calls onRecord(field) per data row, where field("column_name") returns that cell ("" if absent).
   Columns are matched by normalized name, so column order and spelling (spaces vs underscores) don't matter.
   Throws if any of requiredColumns is missing, or the file is empty. */
function readCsv(text, requiredColumns, onRecord) {
    let columnIndex = null;
    parseCSV(text, fields => {
        if (!columnIndex) {
            columnIndex = {};
            fields.forEach((name, position) => columnIndex[normalizeColumnName(name)] = position);
            const missing = requiredColumns.filter(name => columnIndex[name] === undefined);
            if (missing.length) throw new Error("Missing required column(s): " + missing.join(", "));
            return;
        }
        if (fields.length === 1 && fields[0] === "") return;
        onRecord(name => columnIndex[name] === undefined ? "" : (fields[columnIndex[name]] ?? ""));
    });
    if (!columnIndex) throw new Error("File is empty.");
}

/* ---------- tables ----------
   renderTable(containerId, columns, rows, options) fills the element with a sortable table.
   columns: { field, label, numeric, format(value), html(entry), csv(entry), sort(entry), noCsv, truncate, nowrap }
     field   property of the row shown in the cell (and used for sorting / CSV)
     html    custom cell HTML given the whole row; format turns the raw value into display text
     sort    sort value when it isn't simply entry[field]; columns with neither field nor sort can't be sorted
   options: { onRowClick(entry), empty: message when no rows, limit: max rows drawn, highlight(entry) → bool }
   Click a header to sort (click again to reverse); blanks always sort last.
   tableState remembers each table's last rows and sort, so a table's CSV button
   (downloadTableCsv) exports exactly the rows shown, in the order shown, including rows past `limit`.
   All text goes through escapeHtml() so customer/item names can't inject HTML.
   Pages style th.sortable, td.key (truncated), td.nowrap, tr.click and tr.hl. */
const tableState = { exports: {}, sort: {} };   // containerId → { columns, rows, options, shown } / { col, dir }
function renderTable(containerId, columns, rows, options = {}) {
    tableState.exports[containerId] = { columns, rows, options };
    const container = byId(containerId);
    if (!rows.length) { container.innerHTML = `<div class="empty">${escapeHtml(options.empty || "Nothing to show.")}</div>`; tableState.exports[containerId].shown = []; return; }
    const sort = tableState.sort[containerId];
    let shown = rows;
    if (sort && columns[sort.col]) {
        const column = columns[sort.col], valueOf = column.sort || (entry => entry[column.field]);
        const withValue = [], blank = [];
        for (const entry of rows) { const value = valueOf(entry); (value == null || value === "" || (typeof value === "number" && !isFinite(value)) ? blank : withValue).push([value, entry]); }
        withValue.sort((a, b) => (typeof a[0] === "number" && typeof b[0] === "number" ? a[0] - b[0] : String(a[0]).localeCompare(String(b[0]))) * sort.dir);
        shown = withValue.map(pair => pair[1]).concat(blank.map(pair => pair[1]));
    }
    tableState.exports[containerId].shown = shown;
    const limit = options.limit || Infinity;
    let html = "<table><thead><tr>" + columns.map((column, position) => {
        const sortable = column.field || column.sort;
        const arrow = sort && sort.col === position ? (sort.dir > 0 ? " ▲" : " ▼") : "";
        return `<th class="${column.numeric ? "num " : ""}${sortable ? "sortable" : ""}" data-c="${position}">${escapeHtml(column.label)}${arrow}</th>`;
    }).join("") + "</tr></thead><tbody>";
    shown.slice(0, limit).forEach((entry, rowPosition) => {
        const highlight = options.highlight && options.highlight(entry) ? " hl" : "";
        html += `<tr class="${options.onRowClick ? "click" : ""}${highlight}" data-i="${rowPosition}">` + columns.map(column => {
            let cellHtml;
            if (column.html) cellHtml = column.html(entry);
            else { const rawValue = entry[column.field]; cellHtml = escapeHtml(column.format ? column.format(rawValue) : rawValue); }
            const cssClass = (column.numeric ? "num " : "") + (column.truncate ? "key " : "") + (column.nowrap ? "nowrap" : "");
            const title = column.truncate ? ` title="${escapeHtml(entry[column.field])}"` : "";
            return `<td class="${cssClass}"${title}>${cellHtml}</td>`;
        }).join("") + "</tr>";
    });
    html += "</tbody></table>";
    if (shown.length > limit) html += `<div class="empty">Showing ${formatQty(limit)} of ${formatQty(shown.length)} rows. CSV has all of them.</div>`;
    container.innerHTML = html;
    container.querySelectorAll("th.sortable").forEach(header => header.addEventListener("click", () => {
        const position = +header.dataset.c, current = tableState.sort[containerId];
        tableState.sort[containerId] = current && current.col === position ? { col: position, dir: -current.dir }
            : { col: position, dir: columns[position].numeric ? -1 : 1 };
        const saved = tableState.exports[containerId];
        renderTable(containerId, saved.columns, saved.rows, saved.options);
    }));
    if (options.onRowClick) container.querySelectorAll("tr.click").forEach(tableRow =>
        tableRow.addEventListener("click", () => options.onRowClick(shown[+tableRow.dataset.i])));
}
// Forget a table's sort so its next render uses the order the page gives it.
const resetTableSort = containerId => { delete tableState.sort[containerId]; };
// CSV of the rows a table last showed (all of them, in the order shown).
function downloadTableCsv(containerId, fileName) {
    const tableExport = tableState.exports[containerId];
    if (!tableExport || !tableExport.shown) return;
    downloadCsv(fileName, tableExport.columns, tableExport.shown);
}

/* ---------- tooltip ----------
   Needs <div class="tooltip" id="tip"></div> on the page. Positioned next to the mouse and flipped
   so it never runs off the right/bottom edge. */
function showTooltip(event, html) {
    const tooltipElement = byId("tip");
    tooltipElement.innerHTML = html;
    tooltipElement.style.opacity = 1;
    const left = Math.min(event.clientX + 12, window.innerWidth - tooltipElement.offsetWidth - 8);
    const top = event.clientY + 14 + tooltipElement.offsetHeight > window.innerHeight
        ? event.clientY - tooltipElement.offsetHeight - 10 : event.clientY + 14;
    tooltipElement.style.left = left + "px";
    tooltipElement.style.top = top + "px";
}
const hideTooltip = () => byId("tip").style.opacity = 0;

/* ---------- SVG chart helpers ---------- */
// SVG path for a bar with rounded top corners and a square bottom on the baseline.
function roundedTopBarPath(x, y, width, height, radius) {
    if (height <= 0) return "";
    radius = Math.min(radius, height);
    return `M${x},${y + height}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + width - radius}Q${x + width},${y} ${x + width},${y + radius}V${y + height}Z`;
}
// Round an axis maximum up to a "nice" number (1, 2, 2.5, 5 or 10 × a power of ten), e.g. 1.93M → 2M.
function niceCeiling(value) {
    const magnitude = Math.pow(10, Math.floor(Math.log10(value))), leading = value / magnitude;
    return (leading <= 1 ? 1 : leading <= 2 ? 2 : leading <= 2.5 ? 2.5 : leading <= 5 ? 5 : 10) * magnitude;
}

/* Stacked bar chart (SVG).
   buckets: [{ label, segments: [value per series], line?: number }]
   series:  [{ name, color }]
   options: { height, axisFormat, tooltip(bucket, index), onClick(index), selectedIndex,
              marker: { index, fraction, label } (dashed vertical "today" line) } */
function stackedBarChart(container, buckets, series, options = {}) {
    const width = Math.max(320, container.clientWidth || 900), height = options.height || 240;
    const margin = { top: 16, right: 12, bottom: 24, left: 62 };
    const plotWidth = width - margin.left - margin.right, plotHeight = height - margin.top - margin.bottom;
    if (!buckets.length) { container.innerHTML = `<div class="empty">Nothing to chart.</div>`; return; }
    const totals = buckets.map(bucket => bucket.segments.reduce((sum, value) => sum + Math.max(0, value), 0));
    const lineValues = buckets.map(bucket => bucket.line).filter(value => value != null);
    const axisMax = niceCeiling(Math.max(1, ...totals, ...lineValues));
    const yPixel = value => margin.top + plotHeight - (value / axisMax) * plotHeight;
    const slotWidth = plotWidth / buckets.length, barGap = Math.min(4, slotWidth * 0.25);
    const axisFormat = options.axisFormat || formatQtyShort;
    let svg = `<svg width="${width}" height="${height}" style="display:block">`;
    for (let gridStep = 0; gridStep <= 4; gridStep++) {
        const gridValue = axisMax * gridStep / 4, gridY = yPixel(gridValue);
        svg += `<line x1="${margin.left}" x2="${width - margin.right}" y1="${gridY}" y2="${gridY}" stroke="var(--grid)"/>`;
        svg += `<text x="${margin.left - 6}" y="${gridY + 4}" text-anchor="end">${axisFormat(gridValue)}</text>`;
    }
    const labelEvery = Math.ceil(buckets.length / Math.max(3, Math.floor(plotWidth / 62)));
    buckets.forEach((bucket, bucketIndex) => {
        const slotX = margin.left + bucketIndex * slotWidth;
        if (bucketIndex === options.selectedIndex) svg += `<rect x="${slotX}" y="${margin.top}" width="${slotWidth}" height="${plotHeight}" fill="var(--grid)"/>`;
        const barX = slotX + barGap / 2, barWidth = Math.max(1, slotWidth - barGap);
        let topSegment = -1;
        bucket.segments.forEach((value, segmentIndex) => { if (value > 0) topSegment = segmentIndex; });
        let stacked = 0;
        bucket.segments.forEach((value, segmentIndex) => {
            if (!(value > 0)) return;
            const segmentTop = yPixel(stacked + value), segmentBottom = yPixel(stacked);
            const color = series[segmentIndex].color;
            svg += segmentIndex === topSegment
                ? `<path d="${roundedTopBarPath(barX, segmentTop, barWidth, segmentBottom - segmentTop, Math.min(3, barWidth / 2))}" fill="${color}"/>`
                : `<rect x="${barX}" y="${segmentTop}" width="${barWidth}" height="${Math.max(0, segmentBottom - segmentTop)}" fill="${color}"/>`;
            stacked += value;
        });
        if (bucketIndex % labelEvery === 0) svg += `<text x="${slotX + slotWidth / 2}" y="${height - 6}" text-anchor="middle">${escapeHtml(bucket.label)}</text>`;
        svg += `<rect class="hit" data-i="${bucketIndex}" x="${slotX}" y="${margin.top}" width="${slotWidth}" height="${plotHeight}" fill="transparent" style="cursor:${options.onClick ? "pointer" : "default"}"/>`;
    });
    let linePath = "", penDown = false;
    buckets.forEach((bucket, bucketIndex) => {
        if (bucket.line == null) { penDown = false; return; }
        const pointX = margin.left + bucketIndex * slotWidth + slotWidth / 2, pointY = yPixel(bucket.line);
        linePath += (penDown ? "L" : "M") + pointX.toFixed(1) + "," + pointY.toFixed(1);
        penDown = true;
    });
    if (linePath) svg += `<path d="${linePath}" fill="none" stroke="var(--fg)" stroke-width="2" stroke-dasharray="5 3" opacity=".75" pointer-events="none"/>`;
    if (options.marker) {
        const markerX = margin.left + (options.marker.index + options.marker.fraction) * slotWidth;
        svg += `<line x1="${markerX}" x2="${markerX}" y1="${margin.top - 4}" y2="${margin.top + plotHeight}" stroke="var(--fg)" stroke-dasharray="2 3" opacity=".7" pointer-events="none"/>`;
        svg += `<text x="${markerX + 4}" y="${margin.top + 6}" style="fill:var(--fg)">${escapeHtml(options.marker.label || "today")}</text>`;
    }
    svg += "</svg>";
    container.innerHTML = svg;
    container.querySelectorAll(".hit").forEach(hitArea => {
        const bucketIndex = +hitArea.dataset.i;
        if (options.tooltip) {
            hitArea.addEventListener("mousemove", event => showTooltip(event, options.tooltip(buckets[bucketIndex], bucketIndex)));
            hitArea.addEventListener("mouseleave", hideTooltip);
        }
        if (options.onClick) hitArea.addEventListener("click", () => options.onClick(bucketIndex));
    });
}
// Legend chips for a chart's series: [{ name, color }]. `extra` is appended as-is (HTML).
const legendHtml = (series, extra = "") => series.map(entry => `<span><i class="sw" style="background:${entry.color}"></i>${escapeHtml(entry.name)}</span>`).join("") + extra;

/* ---------- CSV download ----------
   columns: { field, label, csv(entry), format(value), noCsv }. Numbers are exported raw (not "$1,234")
   so they stay numeric in Excel; other values go through column.csv / column.format when given.
   The file is built in memory and saved via a temporary download link. Nothing is uploaded. */
function downloadCsv(fileName, columns, rows) {
    columns = columns.filter(column => !column.noCsv);
    const csvQuote = value => { const text = String(value ?? ""); return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };
    const exportValue = (column, entry) => {
        if (column.csv) return column.csv(entry);
        const rawValue = entry[column.field];
        if (typeof rawValue === "number") return rawValue;
        return column.format ? column.format(rawValue) : rawValue;
    };
    const csvLines = [columns.map(column => csvQuote(column.label)).join(",")];
    for (const entry of rows) csvLines.push(columns.map(column => csvQuote(exportValue(column, entry))).join(","));
    const blob = new Blob([csvLines.join("\n")], { type: "text/csv" });
    const downloadLink = document.createElement("a");
    downloadLink.href = URL.createObjectURL(blob);
    downloadLink.download = fileName;
    downloadLink.click();
    setTimeout(() => URL.revokeObjectURL(downloadLink.href), 1000);
}

/* ---------- IndexedDB cache (remember the last loaded files) ----------
   IndexedDB is the browser's built-in database; pages use it only so the last loaded files are
   still there when the page is reopened. Nothing leaves the computer.
       const cache = createCache({ dbName: "weeklySalesDash", version: 2 });
       cache.save("model", data);          // data must carry data.version === version
       const data = await cache.load("model");   // null if missing or saved with a different version
   Give each page its own dbName so pages never collide. Bump version when the cached shape
   changes; older caches are then ignored. Errors are swallowed: caching is a convenience. */
function createCache({ dbName, storeName = "data", version }) {
    const openDatabase = () => new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName, 1);
        request.onupgradeneeded = event => {
            const database = event.target.result;
            if (!database.objectStoreNames.contains(storeName)) database.createObjectStore(storeName, { keyPath: "id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    async function save(recordId, data) {
        try {
            const database = await openDatabase();
            await new Promise((resolve, reject) => {
                const transaction = database.transaction(storeName, "readwrite");
                transaction.objectStore(storeName).put({ id: recordId, data });
                transaction.oncomplete = resolve;
                transaction.onerror = () => reject(transaction.error);
            });
        } catch (error) { console.warn("Could not cache data", error); }
    }
    async function load(recordId) {
        try {
            const database = await openDatabase();
            const record = await new Promise((resolve, reject) => {
                const transaction = database.transaction(storeName, "readonly");
                const request = transaction.objectStore(storeName).get(recordId);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            return record && record.data && record.data.version === version ? record.data : null;
        } catch (error) { return null; }
    }
    return { save, load };
}
