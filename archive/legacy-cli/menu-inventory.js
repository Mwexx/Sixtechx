const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");

const rl = readline.createInterface({ 
    input: stdin, 
    output: stdout 
});
//Initial inventory
const products = [
    { name: "Body Lotion", price: 500, stock: 10 },
    { name: "Shampoo", price: 300, stock: 15 },
    { name: "Face Serum", price: 800, stock: 5 },
    { name: "Petroleum Jelly", price: 250, stock: 20 },
    { name: "Hair Oil", price: 400, stock: 0 },
    { name: "Conditioner", price: 600, stock: 7 }
];

//Display menu
function displayMenu() {
    console.log("\n===== SIXTECHX INVENTORY SYSTEM =====");
    console.log("1. Add New Product");
    console.log("2. View All Products");
    console.log("3. Record a Sale");
    console.log("4. Restock Product");
    console.log("5. View All Stock Alerts");
    console.log("6. Generate Iventory Report");
    console.log("7. Exit");
}

//Find product by name
function findProduct(name) {
    return products.find(
        product => product.name.toLowerCase() === name.toLowerCase()
    );
}

//Add Product
async function addProduct() {
    const name = (await rl.question("Enter product name: ")).trim();
    const price = Number(await rl.question("Product price: "));
    const stock = Number(await rl.question("Stock quantity: "));

    if (
        name === "" ||
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isInteger(stock) ||
        stock < 0
    )
    {
        console.log("Invalid input. Please try again.");
        return;
    }

    if (findProduct(name)) {
        console.log("A product with that name already exists. ");
        return;
    }

    products.push({ name, price, stock });
    console.log("Product added successfully!");
}

//View products
function viewProducts() {
    console.log("\n===== PRODUCT INVENTORY =====");

    for (const product of products) {
        console.log("--------------------------------");
        console.log("Name: ", product.name);
        console.log("Price: ksh", product.price);
        console.log("Stock: ", product.stock);
        console.log("Stock Value: ksh", product.price * product.stock);
    }
}
//Record a sale
async function recordSale() {
    const name = (await rl.question("Product name: ")).trim();
    const product = findProduct(name);

    if (!product) {
        console.log("Product not found.");
        return;
    }

    const quantity = Number(await rl.question("Quantity sold: "));

    if (!Number.isInteger(quantity) || quantity <= 0) {
        console.log("Enter a valid positive quantity.");
        return;
    }

    if (quantity > product.stock) {
        console.log("Not enough stock available."); 
        return;
    }

    product.stock -= quantity;

    const revenue = quantity * product.price;

    console.log("Sale recorded successfully!");
    console.log("Revenue: Ksh", revenue);
    console.log("Remaining stock: ", product.stock);
}

//Restock product
async function restockProduct() {
    const name = (await rl.question("Product name: ")).trim();
    const product = findProduct(name);
    if (!product) {
        console.log("Product not found.");
        return;
    }

    const quantity = Number(await rl.question("Quantity to add: "));

    if (!Number.isInteger(quantity) || quantity <= 0) {
        console.log("Enter a valid positive quantity.");
        return;
    }

    product.stock += quantity;

    console.log("Stock updated successfully!");
    console.log("New stock: ", product.stock);
}

//Low stock alerts
function viewStockAlerts() {
    console.log("\n===== LOW STOCK ALERTS =====");

    let found = false;

    for (const product of products) {
        if (product.stock < 10) {
            console.log(product.name, "- Stock:", product.stock);
            found = true;
        }
    }

    if (!found) {
        console.log("No Low-Stock Products.");
    }
}

    //Inventory report
    function inventoryReport() {
        let totalItems = 0;
        let totalValue = 0;

        for (const product of products) {
            totalItems += product.stock;
            totalValue += product.stock * product.price;
        }

        console.log("\n===== INVENTORY REPORT =====");
        console.log("Total Products: ", products.length);
        console.log("Total Physical Items: ", totalItems);
        console.log("Total Stock Value: ksh", totalValue);
    }

    //Main function
    async function main() {
        let running = true;

        try {
            while (running) {
                displayMenu();

                const choice = await rl.question("\nEnter your choice (1-7): ");

                switch (choice.trim()) {
                    case "1":
                        await addProduct();
                        break;
                    case "2":
                        await viewProducts();
                        break;
                    case "3":
                        await recordSale();
                        break;
                    case "4":
                        await restockProduct();
                        break;
                    case "5":
                        viewStockAlerts();
                        break;
                    case "6":
                        inventoryReport();
                        break;
                    case "7":
                        console.log("Thank you for using SixTechX Inventory");
                        running = false;
                        console.log("Exiting...");
                        break;
                    default:
                        console.log("Invalid choice. Please select a number from 1 to 7.");
                }
            }
        } finally {
            rl.close();
        }
    }

    main();