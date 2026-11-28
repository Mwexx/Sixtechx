
const fs = require("node:fs/promises");
const path = require("node:path");
const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");

const rl = readline.createInterface({
    input: stdin,
    output: stdout
});

// JSON file location
const filePath = path.join(__dirname, "inventory.json");
const salesFilePath = path.join(__dirname, "sales.json");
let products = [];
let sales = [];

// Default inventory
const defaultProducts = [
    { name: "Body Lotion", price: 200, stock: 10 },
    { name: "Shampoo", price: 100, stock: 15 },
    { name: "Face Serum", price: 200, stock: 5 },
    { name: "Petroleum Jelly", price: 250, stock: 20 },
    { name: "Hair Oil", price: 400, stock: 0 },
    { name: "Conditioner", price: 600, stock: 7 }
];

// Load inventory from JSON
async function loadInventory() {
    try {
        const data = await fs.readFile(filePath, "utf8");
        products = JSON.parse(data);

        console.log("Inventory loaded successfully!");
    } catch (error) {
        if (error.code === "ENOENT") {
            products = [...defaultProducts];

            await saveInventory();
            console.log("New inventory created!");
        } else {
            throw error;
        }
    }
}

// Save inventory to JSON
async function saveInventory() {
    const data = JSON.stringify(products, null, 2);
    await fs.writeFile(filePath, data, "utf8");
}

// Load sales from JSON
async function loadSales() {
    try {
        const data = await fs.readFile(salesFilePath, "utf8");
        sales = JSON.parse(data);

        if (!Array.isArray(sales)) {
            throw new Error("Sales data must be an array.");
        }

        console.log("Sales history loaded successfully!");
    } catch (error) {
        if (error.code === "ENOENT") {
            sales = [];
            await saveSales();
            console.log("New sales history created!");
        } else {
            throw error;
        }
    }
}

// Save sales to JSON
async function saveSales() {
    const data = JSON.stringify(sales, null, 2);
    await fs.writeFile(salesFilePath, data, "utf8");
}

// Display menu
function displayMenu() {
    console.log("\n===== SIXTECHX INVENTORY =====");
    console.log("1. Add New Product");
    console.log("2. View All Products");
    console.log("3. Record a Sale");
    console.log("4. Restock Product");
    console.log("5. Low Stock Alerts");
    console.log("6. Inventory Report");
    console.log("7. Exit");
    console.log("8. View Sales History");
    console.log("9. Daily and Monthly Sales Reports");
    console.log("10.Product Profit Report");
}

// Find product
function findProduct(name) {
    return products.find(
        product => product.name.toLowerCase() === name.toLowerCase()
    );
}

// Add product

async function addProduct() {
    const name = (await rl.question("Product name: ")).trim();

    const price = Number(
        await rl.question("Selling price: ")
    );

    const costPrice = Number(
        await rl.question("Purchase cost per unit: ")
    );

    const stock = Number(
        await rl.question("Stock quantity: ")
    );

    if (
        name === "" ||
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isFinite(costPrice) ||
        costPrice < 0 ||
        costPrice > price ||
        !Number.isInteger(stock) ||
        stock < 0
    ) {
        console.log("Invalid product details.");
        return;
    }

    if (findProduct(name)) {
        console.log("Product already exists.");
        return;
    }

    products.push({
        name,
        price,
        costPrice,
        stock
    });

    await saveInventory();

    console.log("Product added and saved successfully!");
}


// View products
function viewProducts() {
    console.log("\n===== PRODUCT INVENTORY =====");

    for (const product of products) {
        console.log("-----------------------");
        console.log("Name:", product.name);
        console.log("Price: KSh", product.price);
        console.log("Stock:", product.stock);
        console.log("Value: KSh", product.price * product.stock);
    }
}
// Record and save a sale

async function recordSale() {
    const name = (await rl.question("Product name: ")).trim();
    const product = findProduct(name);

    if (!product) {
        console.log("Product not found.");
        return;
    }

    if (!Number.isFinite(product.costPrice)) {
        console.log("This product has no purchase cost recorded.");
        console.log("Update its cost price before recording a sale.");
        return;
    }

    const quantity = Number(
        await rl.question("Quantity sold: ")
    );

    if (!Number.isInteger(quantity) || quantity <= 0) {
        console.log("Invalid quantity.");
        return;
    }

    if (quantity > product.stock) {
        console.log("Not enough stock.");
        return;
    }

    const unitPrice = product.price;
    const costPrice = product.costPrice;

    const revenue = quantity * unitPrice;
    const totalCost = quantity * costPrice;
    const grossProfit = revenue - totalCost;

    product.stock -= quantity;

    const sale = {
        product: product.name,
        quantity,
        unitPrice,
        costPrice,
        revenue,
        totalCost,
        grossProfit,
        date: new Date().toISOString()
    };

    sales.push(sale);

    await saveInventory();
    await saveSales();

    console.log("\n===== SALE SUMMARY =====");
    console.log("Product:", product.name);
    console.log("Quantity sold:", quantity);
    console.log("Revenue: KSh", revenue);
    console.log("Cost of Goods Sold: KSh", totalCost);
    console.log("Gross Profit: KSh", grossProfit);
    console.log("Remaining Stock:", product.stock);

    console.log("\nSale recorded successfully!");
}


// View sales history
function viewSalesHistory() {
    console.log("\n===== SALES HISTORY =====");

    if (sales.length === 0) {
        console.log("No sales recorded yet.");
        return;
    }

    for (const sale of sales) {
        console.log("-----------------------");
        console.log("Product:", sale.product);
        console.log("Quantity:", sale.quantity);
        console.log("Unit Price: KSh", sale.unitPrice);
        console.log("Cost Price: KSh", sale.costPrice);
        console.log("Revenue: KSh", sale.revenue);
        console.log("Total Cost: KSh", sale.totalCost);
        console.log("Gross Profit: KSh", sale.grossProfit);
        console.log("Date:", sale.date);
    }

   const totalRevenue = sales.reduce(
    (total, sale) => total + (sale.revenue ?? sale.total ?? 0), 0
);

const totalProfit = sales.reduce(
    (total, sale) => total + (sale.grossProfit ?? 0), 0
);

console.log("-----------------------");
console.log("Total Transactions:", sales.length);
console.log("Total Sales Revenue: KSh", totalRevenue);
console.log("Total Gross Profit: KSh", totalProfit);
}

// Generate daily and monthly sales and profit reports
function salesReports() {
    const now = new Date();

    const today = now.toLocaleDateString("en-CA");
    const currentMonth = today.slice(0, 7);

    let dailyRevenue = 0;
    let dailyCost = 0;
    let dailyProfit = 0;
    let dailyTransactions = 0;
    let dailyUnits = 0;
    let dailyProfitRecords = 0;

    let monthlyRevenue = 0;
    let monthlyCost = 0;
    let monthlyProfit = 0;
    let monthlyTransactions = 0;
    let monthlyUnits = 0;
    let monthlyProfitRecords = 0;

    const productSales = {};

    for (const sale of sales) {
        const saleDate = new Date(sale.date);

        if (Number.isNaN(saleDate.getTime())) {
            continue;
        }

        const date = saleDate.toLocaleDateString("en-CA");
        const month = date.slice(0, 7);

        // Support both old and new sales records
        const revenue = sale.revenue ?? sale.total ?? 0;

        // Daily report
        if (date === today) {
            dailyRevenue += revenue;
            dailyTransactions++;
            dailyUnits += sale.quantity;

            if (
                Number.isFinite(sale.totalCost) &&
                Number.isFinite(sale.grossProfit)
            ) {
                dailyCost += sale.totalCost;
                dailyProfit += sale.grossProfit;
                dailyProfitRecords++;
            }
        }

        // Monthly report
        if (month === currentMonth) {
            monthlyRevenue += revenue;
            monthlyTransactions++;
            monthlyUnits += sale.quantity;

            if (
                Number.isFinite(sale.totalCost) &&
                Number.isFinite(sale.grossProfit)
            ) {
                monthlyCost += sale.totalCost;
                monthlyProfit += sale.grossProfit;
                monthlyProfitRecords++;
            }

            productSales[sale.product] =
                (productSales[sale.product] || 0) + sale.quantity;
        }
    }

    console.log("\n===== DAILY SALES REPORT =====");
    console.log("Date:", today);
    console.log("Transactions:", dailyTransactions);
    console.log("Units Sold:", dailyUnits);
    console.log("Total Revenue: KSh", dailyRevenue);
    console.log("Cost of Goods Sold: KSh", dailyCost);

    if (dailyProfitRecords > 0) {
        const dailyMargin =
            dailyRevenue > 0 ? (dailyProfit / dailyRevenue) * 100 : 0;

        console.log("Gross Profit: KSh", dailyProfit);
        console.log("Profit Margin:", dailyMargin.toFixed(2) + "%");
    } else {
        console.log("Gross Profit: Not available");
    }

    if (dailyProfitRecords < dailyTransactions) {
        console.log(
            "Note: Some older sales have no recorded cost information."
        );
    }

    console.log("\n===== MONTHLY SALES REPORT =====");
    console.log("Month:", currentMonth);
    console.log("Transactions:", monthlyTransactions);
    console.log("Units Sold:", monthlyUnits);
    console.log("Total Revenue: KSh", monthlyRevenue);
    console.log("Cost of Goods Sold: KSh", monthlyCost);

    if (monthlyProfitRecords > 0) {
        const monthlyMargin =
            monthlyRevenue > 0 ? (monthlyProfit / monthlyRevenue) * 100 : 0;

        console.log("Gross Profit: KSh", monthlyProfit);
        console.log("Profit Margin:", monthlyMargin.toFixed(2) + "%");
    } else {
        console.log("Gross Profit: Not available");
    }

    if (monthlyProfitRecords < monthlyTransactions) {
        console.log(
            "Note: Some older sales have no recorded cost information."
        );
    }

    console.log("\n===== BEST-SELLING PRODUCTS THIS MONTH =====");

    const rankedProducts = Object.entries(productSales)
        .sort((a, b) => b[1] - a[1]);

    if (rankedProducts.length === 0) {
        console.log("No sales recorded this month.");
    } else {
        for (const [product, quantity] of rankedProducts) {
            console.log(product, "- Units sold:", quantity);
        }
    }
}


function productProfitReport() {
    const productReports = {};

    for (const sale of sales) {
        const name = sale.product;

        if (!productReports[name]) {
            productReports[name] = {
                units: 0,
                revenue: 0,
                cost: 0,
                profit: 0,
                profitRecords: 0,
                missingCostRecords: 0
            };
        }

        const report = productReports[name];

        // Support old and new sales records
        const revenue = sale.revenue ?? sale.total ?? 0;

        report.units += sale.quantity;
        report.revenue += revenue;

        // Only calculate profit where cost information exists
        if (
            Number.isFinite(sale.totalCost) &&
            Number.isFinite(sale.grossProfit)
        ) {
            report.cost += sale.totalCost;
            report.profit += sale.grossProfit;
            report.profitRecords++;
        } else {
            report.missingCostRecords++;
        }
    }

    console.log("\n===== PRODUCT PROFIT REPORT =====");

    const products = Object.entries(productReports);

    if (products.length === 0) {
        console.log("No sales records available.");
        return;
    }

    for (const [name, report] of products) {
        console.log("\n------------------------------");
        console.log("Product:", name);
        console.log("Units Sold:", report.units);
        console.log("Total Revenue: KSh", report.revenue);
        console.log("Recorded Cost: KSh", report.cost);

        if (report.profitRecords > 0) {
            const recordedRevenue =
    report.profitRecords > 0
        ? report.profit + report.cost
        : 0;

           const margin =
    recordedRevenue > 0
        ? (report.profit / recordedRevenue) * 100
        : 0;

            console.log("Recorded Gross Profit: KSh", report.profit);
            console.log("Profit Margin on Recoded Sales:", margin.toFixed(2) + "%");
        } else {
            console.log("Gross Profit: Not available");
        }

        if (report.missingCostRecords > 0) {
            console.log(
                "Warning:",
                report.missingCostRecords,
                "older sale record(s) have missing cost information."
            );
        }
    }
}

// Restock product
async function restockProduct() {
    const name = (await rl.question("Product name: ")).trim();
    const product = findProduct(name);

    if (!product) {
        console.log("Product not found.");
        return;
    }

    const quantity = Number(await rl.question("Quantity to add: "));

    if (!Number.isInteger(quantity) || quantity <= 0) {
        console.log("Invalid quantity.");
        return;
    }

    product.stock += quantity;

    await saveInventory();

    console.log("Stock updated and saved!");
    console.log("New stock:", product.stock);
}

// Low stock alerts
function lowStockAlerts() {
    console.log("\n===== LOW STOCK ALERTS =====");

    for (const product of products) {
        if (product.stock < 10) {
            console.log(product.name, "- Stock:", product.stock);
        }
    }
}

// Inventory report
function inventoryReport() {
    let totalItems = 0;
    let totalValue = 0;

    for (const product of products) {
        totalItems += product.stock;
        totalValue += product.price * product.stock;
    }

    console.log("\n===== INVENTORY REPORT =====");
    console.log("Total Products:", products.length);
    console.log("Total Physical Items:", totalItems);
    console.log("Total Inventory Value: KSh", totalValue);
}

// Main program
async function main() {
    try {
        await loadInventory();
        await loadSales();

        let running = true;

        while (running) {
            displayMenu();

            const choice = await rl.question("Enter choice (1-10): ");

            switch (choice.trim()) {
                case "1":
                    await addProduct();
                    break;
                case "2":
                    viewProducts();
                    break;
                case "3":
                    await recordSale();
                    break;
                case "4":
                    await restockProduct();
                    break;
                case "5":
                    lowStockAlerts();
                    break;
                case "6":
                    inventoryReport();
                    break;
                case "7":
                    console.log("Thank you for using SixTechX!");
                    running = false;
                    break;
                    case "8":
                    viewSalesHistory();
                    break;
                    case "9":
                    salesReports();
                    break;
                case "10":
                    productProfitReport();
                    break;
                default:
                    console.log("Invalid choice.");
            }
        }
    } finally {
        rl.close();
    }
}

main().catch(error => {
    console.error("Application error:", error.message);
});
