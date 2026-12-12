/* =================================
   SIXTECHX INVENTORY DASHBOARD v3.0
   Complete Rebuild
================================= */

let products = [];
let sales = [];
const inventoryMovementRequests = { IN: 0, OUT: 0 };
let charts = {};
let editingIndex = null;
let sellingIndex = null;
let restockingIndex = null;
let settings = { businessName: "SixTechX Solutions", currencyCode: "KES", locale: "en-KE", defaultLowStockThreshold: 5 };
let currentUser = null;
let adminPage = 1;
let adminSearch = "";
let pendingResetToken = "";
let productSearchQuery = "";

const PALETTE = ["#2563eb", "#16a34a", "#f59e0b", "#dc2626", "#7c3aed", "#0891b2", "#db2777", "#65a30d"];

// Safe element lookup
function el(id) {
    const node = document.getElementById(id);
    if (!node) console.warn("Missing element in HTML:", id);
    return node;
}

function formatCurrency(amount) {
    try {
        return new Intl.NumberFormat(settings.locale, { style: "currency", currency: settings.currencyCode, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(amount || 0));
    } catch {
        return `${settings.currencyCode} ${Number(amount || 0).toFixed(2)}`;
    }
}

function createCell(value) {
    const cell = document.createElement("td");
    cell.textContent = value;
    return cell;
}

function button(label, className, handler) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.className = className;
    btn.addEventListener("click", handler);
    return btn;
}

function threshold(product) {
    const t = Number(product.lowStockThreshold);
    return Number.isFinite(t) ? t : Number(settings.defaultLowStockThreshold || 5);
}

function notify(message, type = "success") {
    const toast = el("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.className = "toast show " + type;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.className = "toast", 3200);
}

async function api(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
        response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options, signal: controller.signal });
    } catch (error) {
        if (error.name === "AbortError") throw new Error("The server took too long to respond. Please try again.");
        throw new Error("Unable to reach the server. Check that it is running and try again.");
    } finally { clearTimeout(timer); }
    const responseText = await response.text();
    let data = {};
    try { data = responseText ? JSON.parse(responseText) : {}; } catch {}
    if (!response.ok) {
        const fallback = response.status === 404
            ? "The API route was not found. Check the Vercel project root and redeploy its api folder."
            : response.status >= 500
                ? "The API could not complete this request. Check the Vercel function logs and database settings."
                : `Request failed (HTTP ${response.status}).`;
        const error = new Error(data.error || fallback);
        error.status = response.status;
        throw error;
    }
    return data;
}

// --- Data Loading ---

async function loadData() {
    try {
        const data = await api("/api/data");
        products = data.products;
        sales = data.sales;
        settings = data.settings || settings;
        applyBusinessSettings();
        renderAll();
        loadAllInventoryTransactions();
        console.log("SixTechX dashboard loaded:", products.length, "products,", sales.length, "sales.");
    } catch (error) {
        console.error("Dashboard load error:", error);
        if (error.status === 401) return showSignedOut("Your session ended. Sign in again.");
        notify("Could not load data: " + error.message, "error");
        const table = el("activeProductTable");
        if (table) { table.replaceChildren(); const row = document.createElement("tr"); const cell = createCell("Unable to load inventory. Use Refresh after the connection is restored."); cell.colSpan = 8; row.appendChild(cell); table.appendChild(row); }
    }
}

function renderAll() {
    updateStatistics();
    displayActiveProducts();
    displayArchivedProducts();
    updateProductSearchSummary();
    displayLowStock();
    displaySales();
    displaySalesOverview(getVisibleSales());
    renderReportSummary();
    renderCharts();
}

function applyBusinessSettings() {
    const business = el("businessNameLabel");
    const footer = el("businessNameFooter");
    if (business) business.textContent = settings.businessName;
    if (footer) footer.textContent = settings.businessName;
    document.title = `${settings.businessName} · Inventory Dashboard`;
    document.querySelectorAll("[data-currency-code]").forEach(node => node.textContent = settings.currencyCode);
    const form = el("settingsForm");
    if (form) {
        form.elements.businessName.value = settings.businessName;
        form.elements.currencyCode.value = settings.currencyCode;
        form.elements.locale.value = settings.locale;
        form.elements.defaultLowStockThreshold.value = settings.defaultLowStockThreshold;
    }
    const quickThreshold = quickForm?.elements?.lowStockThreshold;
    if (quickThreshold && !quickThreshold.dataset.userChanged) quickThreshold.value = settings.defaultLowStockThreshold;
}

// --- Statistics ---

function updateStatistics() {
    const active = products.filter(p => !p.archived);
    const totalStock = active.reduce((t, p) => t + Number(p.stock || 0), 0);
    const totalRevenue = sales.reduce((t, s) => t + Number(s.revenue ?? s.total ?? 0), 0);
    const totalProfit = sales.reduce((t, s) => t + (Number.isFinite(s.grossProfit) ? s.grossProfit : 0), 0);

    el("totalProducts").textContent = active.length;
    el("totalStock").textContent = totalStock.toLocaleString("en-KE");
    el("totalRevenue").textContent = formatCurrency(totalRevenue);
    el("totalProfit").textContent = formatCurrency(totalProfit);
}

function getSearchedProducts(archived) {
    const normalize = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
    const query = normalize(productSearchQuery.trim());
    return products.filter(product => Boolean(product.archived) === archived && (!query ||
        [product.name, product.category, product.id].some(value => normalize(value).includes(query))));
}

function updateProductSearchSummary() {
    const summary = el("productSearchSummary");
    if (!summary) return;
    const activeCount = getSearchedProducts(false).length;
    const archivedCount = getSearchedProducts(true).length;
    const totalCount = activeCount + archivedCount;
    if (!productSearchQuery.trim()) {
        summary.textContent = `${totalCount} product${totalCount === 1 ? "" : "s"} in your inventory.`;
        return;
    }
    summary.textContent = `${totalCount} match${totalCount === 1 ? "" : "es"}: ${activeCount} active, ${archivedCount} archived.`;
}

// --- Active Products Table ---

function displayActiveProducts() {
    const table = el("activeProductTable");
    if (!table) return;
    table.replaceChildren();

    const active = getSearchedProducts(false);

    if (active.length === 0) {
        const row = document.createElement("tr");
        const cell = createCell(productSearchQuery.trim() ? "No active products match your search." : "No active products. Click “Add Product” to create one.");
        cell.colSpan = 8;
        row.appendChild(cell);
        table.appendChild(row);
        return;
    }

    active.forEach(product => {
        const index = products.indexOf(product);
        const row = document.createElement("tr");

        row.appendChild(createCell(product.name));
        row.appendChild(createCell(product.category || "—"));
        row.appendChild(createCell(formatCurrency(product.price)));
        row.appendChild(createCell(Number.isFinite(Number(product.costPrice)) ? formatCurrency(product.costPrice) : "Not recorded"));

        const margin = Number.isFinite(Number(product.costPrice)) ? product.price - product.costPrice : null;
        row.appendChild(createCell(margin === null ? "—" : formatCurrency(margin)));
        row.appendChild(createCell(product.stock));

        const statusCell = document.createElement("td");
        const status = document.createElement("span");
        const isLow = Number(product.stock) <= threshold(product);
        status.className = "status " + (isLow ? "low" : "good");
        status.textContent = isLow ? "Low Stock" : "In Stock";
        statusCell.appendChild(status);
        row.appendChild(statusCell);

        const actionCell = document.createElement("td");
        actionCell.className = "actions";
        actionCell.append(
            button("Add Stock", "btn small primary", () => openRestockModal(index)),
            button("Sell", "btn small success", () => openSellModal(index)),
            button("Edit", "btn small", () => openModal(index)),
            button("Archive", "btn small", () => toggleArchive(index, true)),
            button("Delete", "btn small danger", () => deleteProduct(index, product))
        );
        row.appendChild(actionCell);
        table.appendChild(row);
    });
}

// --- Archived Products Table ---

function displayArchivedProducts() {
    const table = el("archivedProductTable");
    if (!table) return;
    table.replaceChildren();

    const archived = getSearchedProducts(true);

    if (archived.length === 0) {
        const row = document.createElement("tr");
        const cell = createCell(productSearchQuery.trim() ? "No archived products match your search." : "No archived products.");
        cell.colSpan = 5;
        row.appendChild(cell);
        table.appendChild(row);
        return;
    }

    archived.forEach(product => {
        const index = products.indexOf(product);
        const row = document.createElement("tr");
        row.style.opacity = "0.7";

        row.appendChild(createCell(product.name));
        row.appendChild(createCell(product.category || "—"));
        row.appendChild(createCell(formatCurrency(product.price)));
        row.appendChild(createCell(product.stock));

        const actionCell = document.createElement("td");
        actionCell.className = "actions";
        actionCell.append(
            button("Unarchive", "btn small primary", () => toggleArchive(index, false)),
            button("Delete", "btn small danger", () => deleteProduct(index, product))
        );
        row.appendChild(actionCell);
        table.appendChild(row);
    });
}

// --- Product Actions ---
//
async function toggleArchive(index, isArchived) {
    const product = products[index];
    if (!product) return notify("Product not found.", "error");

    try {
        // Send the update to the server
        await api(`/api/products/${product.id}`, { 
            method: "PUT", 
            body: JSON.stringify({ archived: isArchived }) 
        });
        
        // Show success message
        notify(`"${product.name}" ${isArchived ? "archived" : "restored to active inventory"}.`);
        
        // Force a complete reload of data and UI
        await loadData();
    } catch (error) { 
        notify(error.message, "error"); 
    }
}

async function deleteProduct(index, product) {
    if (!confirm(`Permanently delete "${product.name}"? This cannot be undone.`)) return;
    try {
        await api(`/api/products/${product.id}`, { method: "DELETE" });
        notify(`"${product.name}" deleted permanently.`);
        await loadData();
    } catch (error) { notify(error.message, "error"); }
}

// --- Sell Modal ---

const sellModal = el("sellModal");
const sellForm = el("sellForm");
const restockModal = el("restockModal");
const restockForm = el("restockForm");

function openRestockModal(index) {
    restockingIndex = index;
    const product = products[index];
    restockForm.reset();
    el("restockModalInfo").textContent = `${product.name} · Current stock: ${product.stock} units`;
    updateRestockPreview();
    restockModal.classList.remove("hidden");
    restockForm.elements.quantity.focus();
}

function closeRestockModal() {
    restockModal.classList.add("hidden");
    restockingIndex = null;
}

function updateRestockPreview() {
    if (restockingIndex === null) return;
    const currentStock = Number(products[restockingIndex].stock);
    const addition = Number(restockForm.elements.quantity.value);
    el("restockPreview").textContent = Number.isInteger(addition) && addition > 0
        ? `New stock total: ${(currentStock + addition).toLocaleString()}`
        : `Current stock: ${currentStock.toLocaleString()} units`;
}

if (restockModal) {
    restockModal.addEventListener("click", event => { if (event.target === restockModal) closeRestockModal(); });
    el("cancelRestockModal").addEventListener("click", closeRestockModal);
    restockForm.elements.quantity.addEventListener("input", updateRestockPreview);
    restockForm.addEventListener("submit", async event => {
        event.preventDefault();
        if (restockingIndex === null) return;
        const product = products[restockingIndex];
        const quantity = Number(restockForm.elements.quantity.value);
        if (!Number.isSafeInteger(quantity) || quantity < 1) return notify("Enter a whole number of units greater than zero.", "error");
        try {
            const result = await api(`/api/products/${product.id}/restock`, { method: "POST", body: JSON.stringify({ quantity }) });
            notify(`Added ${quantity} units to "${product.name}". New stock: ${result.stock}.`);
            closeRestockModal();
            await loadData();
        } catch (error) { notify(error.message, "error"); }
    });
}

function openSellModal(index) {
    sellingIndex = index;
    const product = products[index];
    sellForm.reset();
    sellForm.elements.quantity.max = product.stock;
    sellForm.elements.quantity.value = 1;

    el("sellModalInfo").textContent = `Selling: ${product.name} · Stock available: ${product.stock} · Price: ${formatCurrency(product.price)}`;
    updateSellPreview();
    sellModal.classList.remove("hidden");
}

function closeSellModal() {
    sellModal.classList.add("hidden");
    sellingIndex = null;
}

function updateSellPreview() {
    if (sellingIndex === null) return;
    const product = products[sellingIndex];
    const qty = Number(sellForm.elements.quantity.value) || 0;
    el("sellRevenuePreview").textContent = `Estimated Revenue: ${formatCurrency(qty * product.price)}`;
}

if (sellModal) {
    sellModal.addEventListener("click", e => { if (e.target === sellModal) closeSellModal(); });
    el("cancelSellModal").addEventListener("click", closeSellModal);
    sellForm.elements.quantity.addEventListener("input", updateSellPreview);

    sellForm.addEventListener("submit", async e => {
        e.preventDefault();
        if (sellingIndex === null) return;
        const product = products[sellingIndex];
        const qty = Number(sellForm.elements.quantity.value);

        if (!Number.isFinite(qty) || qty <= 0) return notify("Invalid quantity.", "error");
        if (qty > product.stock) return notify(`Only ${product.stock} units available.`, "error");

        try {
            await api("/api/sales", { method: "POST", body: JSON.stringify({ productId: product.id, quantity: qty }) });
            notify(`Sold ${qty} × ${product.name}.`);
            closeSellModal();
            await loadData();
        } catch (error) { notify(error.message, "error"); }
    });
}

// --- Add / Edit Modal ---

const modal = el("productModal");
const form = el("productForm");

function openModal(index) {
    editingIndex = index ?? null;
    form.reset();
    el("modalTitle").textContent = editingIndex === null ? "Add Product" : "Edit Product";

    if (editingIndex !== null) {
        const p = products[editingIndex];
        const f = form.elements;
        f.name.value = p.name;
        f.category.value = p.category || "";
        f.stock.value = p.stock;
        f.costPrice.value = Number.isFinite(Number(p.costPrice)) ? p.costPrice : "";
        f.price.value = p.price;
        f.lowStockThreshold.value = threshold(p);
    } else form.elements.lowStockThreshold.value = settings.defaultLowStockThreshold;
    updateMarginPreview();
    modal.classList.remove("hidden");
}

function closeModal() {
    modal.classList.add("hidden");
    editingIndex = null;
}

function updateMarginPreview() {
    const f = form.elements;
    const cost = Number(f.costPrice.value);
    const price = Number(f.price.value);
    const preview = el("marginPreview");
    if (Number.isFinite(cost) && Number.isFinite(price) && price > 0) {
        const margin = price - cost;
        preview.textContent = `Profit per unit: ${formatCurrency(margin)} · Margin: ${((margin / price) * 100).toFixed(1)}%`;
    } else {
        preview.textContent = "Profit per unit: —";
    }
}

if (modal) {
    el("openAddModal").addEventListener("click", () => openModal(null));
    el("cancelModal").addEventListener("click", closeModal);
    modal.addEventListener("click", e => { if (e.target === modal) closeModal(); });
    form.elements.costPrice.addEventListener("input", updateMarginPreview);
    form.elements.price.addEventListener("input", updateMarginPreview);

    form.addEventListener("submit", async e => {
        e.preventDefault();
        const f = form.elements;
        const payload = {
            name: f.name.value.trim(), category: f.category.value.trim(), stock: Number(f.stock.value),
            costPrice: Number(f.costPrice.value), price: Number(f.price.value),
            lowStockThreshold: Number(f.lowStockThreshold.value)
        };
        try {
            if (editingIndex === null) {
                await api("/api/products", { method: "POST", body: JSON.stringify(payload) });
                notify(`"${payload.name}" added.`);
            } else {
                await api(`/api/products/${products[editingIndex].id}`, { method: "PUT", body: JSON.stringify(payload) });
                notify(`"${payload.name}" updated.`);
            }
            closeModal();
            await loadData();
        } catch (error) { notify(error.message, "error"); }
    });
}

// --- Quick Add Form ---

const quickForm = el("quickAddForm");
if (quickForm) {
    quickForm.addEventListener("submit", async e => {
        e.preventDefault();
        const f = e.target.elements;
        const payload = {
            name: f.name.value.trim(), category: f.category.value.trim(), stock: Number(f.stock.value),
            costPrice: Number(f.costPrice.value), price: Number(f.price.value),
            lowStockThreshold: Number(f.lowStockThreshold.value)
        };
        try {
            await api("/api/products", { method: "POST", body: JSON.stringify(payload) });
            notify(`"${payload.name}" added to inventory.`);
            e.target.reset();
            f.stock.value = 0;
            f.lowStockThreshold.value = settings.defaultLowStockThreshold;
            delete f.lowStockThreshold.dataset.userChanged;
            await loadData();
        } catch (error) { notify(error.message, "error"); }
    });
}

// --- Low Stock / Sales / Overview ---

function displayLowStock() {
    const container = el("lowStock");
    if (!container) return;
    container.replaceChildren();

    const low = products.filter(p => !p.archived && Number(p.stock) <= threshold(p)).sort((a, b) => Number(a.stock) - Number(b.stock));

    if (low.length === 0) { container.textContent = "All active products have sufficient stock."; return; }

    low.forEach(product => {
        const item = document.createElement("div");
        item.className = "alert-item";
        const name = document.createElement("span"); name.textContent = product.name;
        const qty = document.createElement("strong"); qty.textContent = product.stock + " units left";
        item.append(name, qty);
        container.appendChild(item);
    });
}

function displaySales() {
    const table = el("salesTable");
    if (!table) return;
    table.replaceChildren();

    if (sales.length === 0) {
        const row = document.createElement("tr");
        const cell = createCell("No sales recorded yet.");
        cell.colSpan = 5;
        row.appendChild(cell);
        table.appendChild(row);
        return;
    }

    [...sales].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 15).forEach(sale => {
        const row = document.createElement("tr");
        row.appendChild(createCell(sale.product));
        row.appendChild(createCell(sale.quantity));
        row.appendChild(createCell(formatCurrency(sale.revenue ?? sale.total ?? 0)));
        row.appendChild(createCell(Number.isFinite(sale.grossProfit) ? formatCurrency(sale.grossProfit) : "—"));
        const date = new Date(sale.date);
        row.appendChild(createCell(Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString("en-KE")));
        table.appendChild(row);
    });
}

function renderInventoryTransactions(direction, data) {
    const prefix = direction === "IN" ? "stockIn" : "stockOut";
    const summary = el(`${prefix}Summary`);
    const table = el(`${prefix}Table`);
    const limitNote = el(`${prefix}LimitNote`);
    if (!summary || !table) return;

    summary.replaceChildren();
    table.replaceChildren();
    const isStockIn = direction === "IN";
    const totalUnits = Number(data.summary?.[isStockIn ? "stockIn" : "stockOut"] || 0);
    const transactionCount = Number(data.summary?.[isStockIn ? "stockInTransactions" : "stockOutTransactions"] || 0);
    [[isStockIn ? "Units stocked in" : "Units stocked out", totalUnits.toLocaleString(settings.locale)],
        ["Transactions", transactionCount.toLocaleString(settings.locale)]]
        .forEach(([label, value]) => {
            const item = document.createElement("div"); item.className = "alert-item";
            const title = document.createElement("span"); title.textContent = label;
            const result = document.createElement("strong"); result.textContent = value;
            item.append(title, result);
            summary.appendChild(item);
        });

    const transactions = (data.transactions || []).filter(transaction => transaction.direction === direction);
    if (!transactions.length) {
        const row = document.createElement("tr");
        const cell = createCell(`No stock-${isStockIn ? "in" : "out"} transactions found for this period.`);
        cell.colSpan = 4;
        row.appendChild(cell);
        table.appendChild(row);
    } else {
        transactions.forEach(transaction => {
            const row = document.createElement("tr");
            const date = new Date(transaction.date);
            row.appendChild(createCell(Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString(settings.locale)));
            row.appendChild(createCell(transaction.product));
            row.appendChild(createCell(Number(transaction.quantity).toLocaleString(settings.locale)));
            row.appendChild(createCell(transaction.notes || "—"));
            table.appendChild(row);
        });
    }

    if (limitNote) {
        limitNote.textContent = data.hasMore ? "Showing the latest 500 movements. Totals include all movements in this period." : "";
        limitNote.classList.toggle("hidden", !data.hasMore);
    }
}

async function loadInventoryTransactions(direction, form) {
    const period = form.elements.period.value;
    const date = form.elements[period].value;
    if (!date) return;

    const requestId = ++inventoryMovementRequests[direction];
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const params = new URLSearchParams({ period, date, timeZone, direction });
    try {
        const data = await api(`/api/inventory-transactions?${params}`);
        if (requestId === inventoryMovementRequests[direction]) renderInventoryTransactions(direction, data);
    } catch (error) {
        if (requestId !== inventoryMovementRequests[direction]) return;
        if (error.status === 401) return showSignedOut("Your session ended. Sign in again.");
        console.error("Stock movement load error:", error);
        const table = el(`${direction === "IN" ? "stockIn" : "stockOut"}Table`);
        if (table) {
            table.replaceChildren();
            const row = document.createElement("tr");
            const cell = createCell("Unable to load transactions. Apply the filter again to retry.");
            cell.colSpan = 4;
            row.appendChild(cell);
            table.appendChild(row);
        }
        notify("Could not load stock transactions: " + error.message, "error");
    }
}

function loadAllInventoryTransactions() {
    document.querySelectorAll("[data-movement-filter]").forEach(form => loadInventoryTransactions(form.dataset.direction, form));
}

function displaySalesOverview(records = sales) {
    const container = el("salesOverview");
    if (!container) return;
    container.replaceChildren();

    const revenue = records.reduce((t, s) => t + Number(s.revenue ?? s.total ?? 0), 0);
    const profit = records.reduce((t, s) => t + (Number.isFinite(s.grossProfit) ? s.grossProfit : 0), 0);
    const units = records.reduce((t, s) => t + Number(s.quantity || 0), 0);
    const known = records.filter(s => Number.isFinite(s.grossProfit)).length;

    [["Transactions in range", records.length], ["Units Sold", units], ["Revenue in range", formatCurrency(revenue)], ["Recorded Gross Profit", formatCurrency(profit)], ["Sales with Cost Records", known]]
    .forEach(([label, value]) => {
        const item = document.createElement("div"); item.className = "alert-item";
        const title = document.createElement("span"); title.textContent = label;
        const result = document.createElement("strong"); result.textContent = value;
        item.append(title, result);
        container.appendChild(item);
    });
}

function getVisibleSales() {
    const form = el("reportFilter");
    const start = form?.elements.from.value;
    const end = form?.elements.to.value;
    return sales.filter(sale => {
        const day = String(sale.date || "").slice(0, 10);
        return (!start || day >= start) && (!end || day <= end);
    });
}

function reportRangeLabel() {
    const form = el("reportFilter");
    const start = form?.elements.from.value;
    const end = form?.elements.to.value;
    if (!start && !end) return "All recorded dates";
    return `${start || "Beginning"} to ${end || "Today"}`;
}

function renderReportSummary() {
    const container = el("reportSummary");
    if (!container) return;
    container.replaceChildren();
    const records = getVisibleSales();
    const revenue = records.reduce((sum, sale) => sum + Number(sale.revenue ?? sale.total ?? 0), 0);
    const profit = records.reduce((sum, sale) => sum + (Number.isFinite(sale.grossProfit) ? sale.grossProfit : 0), 0);
    const units = records.reduce((sum, sale) => sum + Number(sale.quantity || 0), 0);
    [["Date range", reportRangeLabel()], ["Transactions", records.length], ["Units sold", units], ["Revenue", formatCurrency(revenue)], ["Recorded gross profit", formatCurrency(profit)]]
        .forEach(([label, value]) => {
            const item = document.createElement("div"); item.className = "alert-item";
            const title = document.createElement("span"); title.textContent = label;
            const result = document.createElement("strong"); result.textContent = value;
            item.append(title, result); container.appendChild(item);
        });
}

function printCell(row, value, tag = "td") {
    const cell = document.createElement(tag);
    cell.textContent = value ?? "";
    row.appendChild(cell);
}

function preparePdfReport() {
    const root = el("printReport");
    root.replaceChildren();
    const title = document.createElement("h1"); title.textContent = settings.businessName;
    const subtitle = document.createElement("p"); subtitle.textContent = `Sales report · ${reportRangeLabel()} · Generated ${new Date().toLocaleString(settings.locale)}`;
    root.append(title, subtitle);
    const records = getVisibleSales();
    const revenue = records.reduce((sum, sale) => sum + Number(sale.revenue ?? sale.total ?? 0), 0);
    const profit = records.reduce((sum, sale) => sum + (Number.isFinite(sale.grossProfit) ? sale.grossProfit : 0), 0);
    const units = records.reduce((sum, sale) => sum + Number(sale.quantity || 0), 0);
    const kpis = document.createElement("div"); kpis.className = "print-kpis";
    [["Transactions", records.length], ["Units sold", units], ["Revenue", formatCurrency(revenue)], ["Recorded gross profit", formatCurrency(profit)]].forEach(([label, value]) => {
        const item = document.createElement("div"); item.className = "print-kpi";
        const name = document.createElement("span"); name.textContent = label;
        const amount = document.createElement("strong"); amount.textContent = value;
        item.append(name, amount); kpis.appendChild(item);
    });
    const heading = document.createElement("h2"); heading.textContent = "Sales transactions";
    const table = document.createElement("table");
    const thead = document.createElement("thead"), header = document.createElement("tr");
    ["Product", "Qty", "Unit price", "Revenue", "Gross profit", "Date"].forEach(value => printCell(header, value, "th"));
    thead.appendChild(header); table.appendChild(thead);
    const tbody = document.createElement("tbody");
    [...records].sort((a, b) => new Date(a.date) - new Date(b.date)).forEach(sale => {
        const row = document.createElement("tr");
        [sale.product, sale.quantity, formatCurrency(sale.unitPrice), formatCurrency(sale.revenue ?? sale.total), Number.isFinite(sale.grossProfit) ? formatCurrency(sale.grossProfit) : "Unknown", new Date(sale.date).toLocaleString(settings.locale)].forEach(value => printCell(row, value));
        tbody.appendChild(row);
    });
    table.appendChild(tbody); root.append(kpis, heading, table);
}

function xmlEscape(value) {
    return String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/[&<>\"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[char]));
}

function excelColumn(number) {
    let result = "";
    while (number > 0) { const remainder = (number - 1) % 26; result = String.fromCharCode(65 + remainder) + result; number = Math.floor((number - 1) / 26); }
    return result;
}

function worksheetXml(rows) {
    const data = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, colIndex) => {
        const ref = `${excelColumn(colIndex + 1)}${rowIndex + 1}`;
        if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}" t="n"><v>${value}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
    }).join("")}</row>`).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data}</sheetData></worksheet>`;
}

function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (-(crc & 1) & 0xEDB88320);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipFiles(files) {
    const encoder = new TextEncoder();
    const localParts = [], centralParts = [];
    let offset = 0, entryCount = 0;
    const u16 = (view, at, n) => view.setUint16(at, n, true);
    const u32 = (view, at, n) => view.setUint32(at, n >>> 0, true);
    for (const [name, content] of Object.entries(files)) {
        const nameBytes = encoder.encode(name), data = encoder.encode(content), checksum = crc32(data);
        const local = new Uint8Array(30 + nameBytes.length); const lv = new DataView(local.buffer);
        u32(lv, 0, 0x04034B50); u16(lv, 4, 20); u16(lv, 6, 0); u16(lv, 8, 0); u16(lv, 10, 0); u16(lv, 12, 33);
        u32(lv, 14, checksum); u32(lv, 18, data.length); u32(lv, 22, data.length); u16(lv, 26, nameBytes.length); u16(lv, 28, 0); local.set(nameBytes, 30);
        localParts.push(local, data);
        const central = new Uint8Array(46 + nameBytes.length); const cv = new DataView(central.buffer);
        u32(cv, 0, 0x02014B50); u16(cv, 4, 20); u16(cv, 6, 20); u16(cv, 8, 0); u16(cv, 10, 0); u16(cv, 12, 0); u16(cv, 14, 0);
        u32(cv, 16, checksum); u32(cv, 20, data.length); u32(cv, 24, data.length); u16(cv, 28, nameBytes.length); u16(cv, 30, 0); u16(cv, 32, 0); u16(cv, 34, 0); u16(cv, 36, 0); u32(cv, 38, 0); u32(cv, 42, offset); u16(cv, 12, 0); u16(cv, 14, 33); central.set(nameBytes, 46);
        centralParts.push(central); offset += local.length + data.length; entryCount++;
    }
    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22); const ev = new DataView(end.buffer);
    u32(ev, 0, 0x06054B50); u16(ev, 4, 0); u16(ev, 6, 0); u16(ev, 8, entryCount); u16(ev, 10, entryCount); u32(ev, 12, centralSize); u32(ev, 16, offset); u16(ev, 20, 0);
    return new Blob([...localParts, ...centralParts, end], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function exportExcel() {
    const records = getVisibleSales();
    const revenue = records.reduce((sum, sale) => sum + Number(sale.revenue ?? sale.total ?? 0), 0);
    const profit = records.reduce((sum, sale) => sum + (Number.isFinite(sale.grossProfit) ? sale.grossProfit : 0), 0);
    const units = records.reduce((sum, sale) => sum + Number(sale.quantity || 0), 0);
    const summary = [["Business", settings.businessName], ["Report period", reportRangeLabel()], ["Transactions", records.length], ["Units sold", units], ["Revenue", revenue], ["Recorded gross profit", profit]];
    const rows = [["Product", "Quantity", "Unit price", "Revenue", "Unit cost", "Total cost", "Gross profit", "Sale date"],
        ...records.map(sale => [sale.product, Number(sale.quantity), Number(sale.unitPrice), Number(sale.revenue ?? sale.total ?? 0), Number.isFinite(sale.unitCost) ? Number(sale.unitCost) : "", Number.isFinite(sale.totalCost) ? Number(sale.totalCost) : "", Number.isFinite(sale.grossProfit) ? Number(sale.grossProfit) : "Unknown", new Date(sale.date).toISOString()])];
    const files = {
        "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
        "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Sales" sheetId="2" r:id="rId2"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
        "xl/worksheets/sheet1.xml": worksheetXml(summary),
        "xl/worksheets/sheet2.xml": worksheetXml(rows)
    };
    const blob = zipFiles(files);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = `sales-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
}

// --- Charts ---

function chartOptions(currency) {
    return {
        responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
        plugins: { legend: { labels: { boxWidth: 12 } } },
        scales: { y: { ticks: { callback: v => currency ? currency + " " + Number(v).toLocaleString(settings.locale) : Number(v).toLocaleString(settings.locale) } } }
    };
}

function renderCharts() {
    if (typeof Chart === "undefined") { console.warn("Chart.js not loaded — skipping charts."); return; }

    Object.values(charts).forEach(c => c.destroy());
    charts = {};

    const activeProducts = products.filter(p => !p.archived);

    // 1. Revenue & profit per day
    const byDay = {};
    const visibleSales = getVisibleSales();
    visibleSales.forEach(s => {
        const day = String(s.date || "").slice(0, 10) || "unknown";
        byDay[day] = byDay[day] || { revenue: 0, profit: 0 };
        byDay[day].revenue += Number(s.revenue ?? s.total ?? 0);
        if (Number.isFinite(s.grossProfit)) byDay[day].profit += s.grossProfit;
    });
    const days = Object.keys(byDay).sort();

    charts.revenue = new Chart(el("revenueChart"), {
        type: "line",
        data: { labels: days, datasets: [
            { label: "Revenue", data: days.map(d => byDay[d].revenue), borderColor: "#2563eb", backgroundColor: "rgba(37,99,235,.12)", fill: true, tension: 0.35 },
            { label: "Gross Profit", data: days.map(d => byDay[d].profit), borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,.12)", fill: true, tension: 0.35 }
        ]},
        options: chartOptions("KSh")
    });

    // 2. Units sold per product
    const units = {};
    visibleSales.forEach(s => { units[s.product] = (units[s.product] || 0) + Number(s.quantity || 0); });
    const uNames = Object.keys(units);

    charts.units = new Chart(el("unitsChart"), {
        type: "bar",
        data: { labels: uNames, datasets: [{ label: "Units Sold", data: uNames.map(n => units[n]), backgroundColor: "#2563eb", borderRadius: 6 }] },
        options: chartOptions("")
    });

    // 3. Stock doughnut (active only)
    charts.stock = new Chart(el("stockChart"), {
        type: "doughnut",
        data: { labels: activeProducts.map(p => p.name), datasets: [{ data: activeProducts.map(p => Number(p.stock || 0)), backgroundColor: PALETTE }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } } } }
    });

    // 4. Revenue per product
    const revByProduct = {};
    visibleSales.forEach(s => { revByProduct[s.product] = (revByProduct[s.product] || 0) + Number(s.revenue ?? s.total ?? 0); });
    const rNames = Object.keys(revByProduct);

    charts.revenueProduct = new Chart(el("revenueProductChart"), {
        type: "bar",
        data: { labels: rNames, datasets: [{ label: `Revenue (${settings.currencyCode})`, data: rNames.map(n => revByProduct[n]), backgroundColor: "#f59e0b", borderRadius: 6 }] },
        options: { ...chartOptions(settings.currencyCode), indexAxis: "y" }
    });
}

const refreshBtn = el("refreshCharts");
if (refreshBtn) refreshBtn.addEventListener("click", loadData);

const productSearchInput = el("productSearchInput");
if (productSearchInput) productSearchInput.addEventListener("input", () => {
    productSearchQuery = productSearchInput.value;
    displayActiveProducts();
    displayArchivedProducts();
    updateProductSearchSummary();
});
const productSearchForm = el("productSearchForm");
if (productSearchForm) productSearchForm.addEventListener("submit", event => {
    event.preventDefault();
    document.getElementById("products")?.scrollIntoView({ behavior: "smooth", block: "start" });
});
const clearProductSearch = el("clearProductSearch");
if (clearProductSearch) clearProductSearch.addEventListener("click", () => {
    if (productSearchInput) productSearchInput.value = "";
    productSearchQuery = "";
    displayActiveProducts();
    displayArchivedProducts();
    updateProductSearchSummary();
    productSearchInput?.focus();
});

document.querySelectorAll("[data-movement-filter]").forEach(movementFilter => {
    const now = new Date();
    const twoDigits = value => String(value).padStart(2, "0");
    movementFilter.elements.month.value = `${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}`;
    movementFilter.elements.year.value = now.getFullYear();

    const syncMovementFilterFields = () => {
        const period = movementFilter.elements.period.value;
        ["month", "year"].forEach(value => {
            const field = movementFilter.querySelector(`[data-period-field="${value}"]`);
            const input = movementFilter.elements[value];
            const active = value === period;
            field.classList.toggle("hidden", !active);
            input.disabled = !active;
        });
    };
    movementFilter.elements.period.addEventListener("change", syncMovementFilterFields);
    movementFilter.addEventListener("submit", event => {
        event.preventDefault();
        loadInventoryTransactions(movementFilter.dataset.direction, movementFilter);
    });
    syncMovementFilterFields();

    const clearMovementFilter = movementFilter.querySelector("[data-current-month]");
    if (clearMovementFilter) clearMovementFilter.addEventListener("click", () => {
        const current = new Date();
        movementFilter.elements.period.value = "month";
        movementFilter.elements.month.value = `${current.getFullYear()}-${twoDigits(current.getMonth() + 1)}`;
        syncMovementFilterFields();
        loadInventoryTransactions(movementFilter.dataset.direction, movementFilter);
    });
});

const reportFilter = el("reportFilter");
if (reportFilter) reportFilter.addEventListener("submit", event => {
    event.preventDefault();
    if (reportFilter.elements.from.value && reportFilter.elements.to.value && reportFilter.elements.from.value > reportFilter.elements.to.value) {
        return notify("The start date must be before the end date.", "error");
    }
    displaySalesOverview(getVisibleSales());
    renderReportSummary();
    renderCharts();
});

const clearReportFilter = el("clearReportFilter");
if (clearReportFilter) clearReportFilter.addEventListener("click", () => {
    reportFilter.reset();
    displaySalesOverview(getVisibleSales());
    renderReportSummary();
    renderCharts();
});

const exportPdfButton = el("exportPdf");
if (exportPdfButton) exportPdfButton.addEventListener("click", () => {
    preparePdfReport();
    const previousTitle = document.title;
    document.title = `${settings.businessName} sales report`;
    window.print();
    setTimeout(() => { document.title = previousTitle; }, 1000);
});

const exportExcelButton = el("exportExcel");
if (exportExcelButton) exportExcelButton.addEventListener("click", () => {
    try { exportExcel(); notify("Excel report downloaded."); }
    catch (error) { console.error("Excel export failed:", error); notify("Could not create the Excel report.", "error"); }
});

const settingsForm = el("settingsForm");
if (settingsForm) settingsForm.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = settingsForm.elements;
    const payload = {
        businessName: fields.businessName.value.trim(),
        currencyCode: fields.currencyCode.value.trim().toUpperCase(),
        locale: fields.locale.value,
        defaultLowStockThreshold: Number(fields.defaultLowStockThreshold.value)
    };
    try {
        const result = await api("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
        settings = result.settings;
        applyBusinessSettings();
        displayActiveProducts();
        displayLowStock();
        displaySalesOverview(getVisibleSales());
        renderReportSummary();
        renderCharts();
        loadAllInventoryTransactions();
        notify("Business settings saved.");
    } catch (error) { notify(error.message, "error"); }
});

const quickThresholdInput = quickForm?.elements?.lowStockThreshold;
if (quickThresholdInput) quickThresholdInput.addEventListener("input", () => { quickThresholdInput.dataset.userChanged = "true"; });

window.addEventListener("unhandledrejection", event => {
    console.error("Unexpected dashboard error:", event.reason);
    notify("Something went wrong. Please refresh the dashboard and try again.", "error");
});

function showSignedOut(message = "") {
    currentUser = null;
    el("dashboardApp").classList.add("hidden");
    el("authShell").classList.remove("hidden");
    el("adminDashboard").classList.add("hidden");
    el("adminNavLink").classList.add("hidden");
    if (!pendingResetToken) showAuthForms();
    el("authMessage").textContent = message;
}

function showAuthForms(activeForm = "") {
    const forms = ["loginForm", "registerForm", "forgotPasswordForm", "resetPasswordForm"];
    document.querySelectorAll("[data-password-toggle]").forEach(button => {
        const input = button.closest(".password-input-wrap")?.querySelector("input");
        if (input) input.type = "password";
        button.textContent = "Show";
        button.setAttribute("aria-label", "Show password");
        button.setAttribute("aria-pressed", "false");
    });
    for (const id of forms) el(id).classList.toggle("hidden", activeForm ? id !== activeForm : ["forgotPasswordForm", "resetPasswordForm"].includes(id));
}

async function activateSession(user) {
    currentUser = user;
    el("currentUserName").textContent = user.displayName;
    el("currentUserRole").textContent = user.role === "admin" ? "Administrator" : "User";
    el("authShell").classList.add("hidden");
    el("dashboardApp").classList.remove("hidden");
    const isAdmin = user.role === "admin";
    el("adminDashboard").classList.toggle("hidden", !isAdmin);
    el("adminNavLink").classList.toggle("hidden", !isAdmin);
    if (isAdmin) await loadAdminUsers(1);
    await loadData();
}

function bindAuthForm(formId, endpoint) {
    const form = el(formId);
    if (!form) return;
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const fields = form.elements;
        const payload = { email: fields.email.value.trim(), password: fields.password.value };
        if (fields.displayName) payload.displayName = fields.displayName.value.trim();
        const submit = form.querySelector("button[type=submit]");
        submit.disabled = true;
        el("authMessage").textContent = "";
        try {
            const result = await api(`/api/auth/${endpoint}`, { method: "POST", body: JSON.stringify(payload) });
            form.reset();
            await activateSession(result.user);
        } catch (error) {
            el("authMessage").textContent = error.message;
        } finally { submit.disabled = false; }
    });
}

async function loadAdminUsers(page = adminPage) {
    if (currentUser?.role !== "admin") return;
    adminPage = page;
    const query = new URLSearchParams({ page: String(page), pageSize: "25", search: adminSearch });
    try {
        const data = await api(`/api/admin/users?${query}`);
        const stats = el("adminUserStats");
        stats.replaceChildren();
        [["Users", data.totalUsers], ["Active", data.activeUsers], ["Disabled", data.disabledUsers]].forEach(([label, value]) => {
            const item = document.createElement("span"); item.textContent = `${label}: ${value}`; stats.appendChild(item);
        });
        const table = el("adminUsersTable");
        table.replaceChildren();
        if (!data.users.length) {
            const row = document.createElement("tr"), cell = createCell("No accounts matched your search."); cell.colSpan = 6; row.appendChild(cell); table.appendChild(row);
        }
        for (const account of data.users) {
            const row = document.createElement("tr");
            [account.displayName, account.email, account.role === "admin" ? "Administrator" : "User", account.status, new Date(account.createdAt).toLocaleDateString(settings.locale)].forEach(value => row.appendChild(createCell(value)));
            const actions = document.createElement("td"); actions.className = "actions";
            const self = String(account.id) === String(currentUser.id);
            const roleButton = button(account.role === "admin" ? "Remove admin" : "Make admin", "btn small", () => changeAccount(account.id, { role: account.role === "admin" ? "user" : "admin" }));
            roleButton.disabled = self;
            const statusButton = button(account.status === "active" ? "Disable" : "Enable", `btn small ${account.status === "active" ? "danger" : "success"}`, () => changeAccount(account.id, { status: account.status === "active" ? "disabled" : "active" }));
            statusButton.disabled = self;
            actions.append(roleButton, statusButton); row.appendChild(actions); table.appendChild(row);
        }
        el("adminPageLabel").textContent = `Page ${data.page} · ${data.filteredCount} matching users`;
        el("adminPrevious").disabled = data.page <= 1;
        el("adminNext").disabled = data.page * data.pageSize >= data.filteredCount;
    } catch (error) {
        if (error.status === 401) return showSignedOut("Your session ended. Sign in again.");
        notify(error.message, "error");
    }
}

async function changeAccount(userId, changes) {
    try {
        await api(`/api/admin/users/${userId}`, { method: "PATCH", body: JSON.stringify(changes) });
        notify("Account updated.");
        await loadAdminUsers(adminPage);
    } catch (error) { notify(error.message, "error"); }
}

async function initializeAuthProviders() {
    try {
        const providers = await api("/api/auth/providers");
        el("googleSignInButton").classList.remove("hidden");
        el("googleSignInButton").disabled = !providers.googleEnabled;
        const notes = [];
        if (!providers.googleEnabled) notes.push("Google sign-in is not configured yet.");
        if (!providers.passwordResetEnabled) notes.push("Password reset email is not configured; contact the administrator for help.");
        el("authProviderNote").textContent = notes.join(" ");
    } catch (error) {
        el("authProviderNote").textContent = error.message || "Sign-in services are temporarily unavailable.";
    }
}

bindAuthForm("loginForm", "login");
bindAuthForm("registerForm", "register");

document.querySelectorAll("[data-password-toggle]").forEach(button => {
    button.addEventListener("click", () => {
        const input = button.closest(".password-input-wrap")?.querySelector("input");
        if (!input) return;
        const isVisible = input.type === "password";
        input.type = isVisible ? "text" : "password";
        button.textContent = isVisible ? "Hide" : "Show";
        button.setAttribute("aria-label", `${isVisible ? "Hide" : "Show"} password`);
        button.setAttribute("aria-pressed", String(isVisible));
    });
});

const logoutButton = el("logoutButton");
if (logoutButton) logoutButton.addEventListener("click", async () => {
    try { await api("/api/auth/logout", { method: "POST", body: "{}" }); }
    catch (error) { console.warn("Sign-out request failed:", error.message); }
    showSignedOut("You have signed out.");
});

const googleSignInButton = el("googleSignInButton");
if (googleSignInButton) googleSignInButton.addEventListener("click", () => { window.location.assign("/api/auth/google"); });

const showForgotPassword = el("showForgotPassword");
if (showForgotPassword) showForgotPassword.addEventListener("click", () => { showAuthForms("forgotPasswordForm"); el("authMessage").textContent = ""; });
const backToSignIn = el("backToSignIn");
if (backToSignIn) backToSignIn.addEventListener("click", () => { showAuthForms(); el("authMessage").textContent = ""; });
const resetBackToSignIn = el("resetBackToSignIn");
if (resetBackToSignIn) resetBackToSignIn.addEventListener("click", () => { pendingResetToken = ""; showAuthForms(); el("authMessage").textContent = ""; history.replaceState(null, "", window.location.pathname); });

const forgotPasswordForm = el("forgotPasswordForm");
if (forgotPasswordForm) forgotPasswordForm.addEventListener("submit", async event => {
    event.preventDefault();
    el("authMessage").textContent = "";
    try {
        const result = await api("/api/auth/forgot-password", { method: "POST", body: JSON.stringify({ email: forgotPasswordForm.elements.email.value.trim() }) });
        el("authMessage").textContent = result.message;
        forgotPasswordForm.reset();
    } catch (error) { el("authMessage").textContent = error.message; }
});

const resetPasswordForm = el("resetPasswordForm");
if (resetPasswordForm) resetPasswordForm.addEventListener("submit", async event => {
    event.preventDefault();
    const password = resetPasswordForm.elements.password.value;
    if (password !== resetPasswordForm.elements.confirmPassword.value) return el("authMessage").textContent = "The passwords do not match.";
    try {
        const result = await api("/api/auth/reset-password", { method: "POST", body: JSON.stringify({ token: pendingResetToken, password }) });
        pendingResetToken = "";
        resetPasswordForm.reset();
        history.replaceState(null, "", window.location.pathname);
        showAuthForms();
        el("authMessage").textContent = result.message;
    } catch (error) { el("authMessage").textContent = error.message; }
});

const adminSearchForm = el("adminSearchForm");
if (adminSearchForm) adminSearchForm.addEventListener("submit", event => {
    event.preventDefault();
    adminSearch = adminSearchForm.elements.search.value.trim();
    loadAdminUsers(1);
});
const clearAdminSearch = el("clearAdminSearch");
if (clearAdminSearch) clearAdminSearch.addEventListener("click", () => {
    adminSearchForm.reset(); adminSearch = ""; loadAdminUsers(1);
});
el("adminPrevious").addEventListener("click", () => loadAdminUsers(Math.max(1, adminPage - 1)));
el("adminNext").addEventListener("click", () => loadAdminUsers(adminPage + 1));

async function initializeApp() {
    registerServiceWorker();
    const pageUrl = new URL(window.location.href);
    pendingResetToken = pageUrl.searchParams.get("reset") || "";
    if (pendingResetToken) {
        history.replaceState(null, "", window.location.pathname);
        showAuthForms("resetPasswordForm");
    }
    await initializeAuthProviders();
    if (pendingResetToken) return showSignedOut("");
    try {
        const result = await api("/api/auth/me");
        await activateSession(result.user);
    } catch (error) {
        const googleResult = pageUrl.searchParams.get("google");
        const googleMessages = { cancelled: "Google sign-in was cancelled.", failed: "Google sign-in could not be completed. Try again.", unavailable: "Google sign-in is not configured yet." };
        if (error.status === 401) showSignedOut(googleMessages[googleResult] || "");
        else showSignedOut(error.message);
    }
}

let pendingInstallPrompt = null;
function registerServiceWorker() {
    if ("serviceWorker" in navigator && (location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname))) {
        navigator.serviceWorker.register("/service-worker.js").catch(error => console.warn("App install support is unavailable:", error.message));
    }
}

window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    pendingInstallPrompt = event;
    el("installAppButton").classList.remove("hidden");
});

el("installAppButton").addEventListener("click", async () => {
    if (!pendingInstallPrompt) return;
    pendingInstallPrompt.prompt();
    await pendingInstallPrompt.userChoice;
    pendingInstallPrompt = null;
    el("installAppButton").classList.add("hidden");
});

window.addEventListener("appinstalled", () => {
    pendingInstallPrompt = null;
    el("installAppButton").classList.add("hidden");
});

// --- Start ---
initializeApp();
