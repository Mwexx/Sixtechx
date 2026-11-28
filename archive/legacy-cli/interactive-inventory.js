const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");

const rl = readline.createInterface({
     input: stdin, 
     output: stdout 
    });
    //Existing products
    const products = [
        { name: "Body Lotion", price: 500, stock: 10 },
        {name: "shampoo", price: 350, stock: 15 },
        {name: "Face Serum", price: 800, stock: 5},
        {name: "Petroleum Jelly", price: 250, stock: 20},
        {name: "Hair Oil", price: 400, stock: 0 },
        {name: "Conditioner", price: 600, stock: 7 }
    ];

    //Function to calculate product value
    function calculateStockValue(product) {
        return product.price * product.stock;
    }

    //Function to display inventory
    function displayInventory() {
        console.log("\n==== SIXTECHX INVENTORY ====");
        for (let product of products) {
            console.log("--------------------------------");
            console.log("Product:", product.name);
            console.log("Price: KSH", product.price);
            console.log("Stock:", product.stock); 
            console.log("Value: KSH", calculateStockValue(product));

            if (product.stock === 0) {
                console.log("Stock Status: Out of Stock");
            } else {
                console.log("Stock Status: In Stock");
            }
        }
    }

    // Function to calculate total inventory value
    function calculateTotalValue() {
        let total = 0;
        for (let product of products) {
            total += calculateStockValue(product);
        }
        return total;
    }

    // Function to calculate total physical items
    function calculateTotalItems() {
        let total = 0;
        for (let product of products) {
            total += product.stock;
        }
        return total;
    }

    // Function to display low-stock products
function displayLowStock() {
    console.log("\n==== LOW STOCK ALERT ====");

    for (let product of products) {
        if (product.stock < 10) {
            console.log(product.name, "-Stock:", product.stock);
        }
    }
}
 
// Main program
async function main() {
    try {
        console.log("==== ADD NEW PRODUCT ====");

        const name = (
            await rl.question("Enter product name: ")
        ).trim();

        const price = Number(
            await rl.question("Enter product price: ")
        );

        const stock = Number(
            await rl.question("Enter product stock quantity: ")
        );

        // Validate user input
        if (
            name === "" ||
            !Number.isFinite(price) ||
            price <= 0 ||
            !Number.isInteger(stock) ||
            stock < 0
        ) {
            console.log("Invalid input. Please check your entries.");
            return;
    }

    // Create a new product object
    const newProduct = {
        name: name,
        price: price,
        stock: stock
    };

    // Add product to array
    products.push(newProduct);

    console.log("\nProduct added successfully!");

    displayInventory();

    console.log("\n==== INVENTORY SUMMARY ====");
    console.log("Total Products:", products.length);
    console.log("Total Physical Items:", calculateTotalItems());
    console.log("Total Inventory Value: KSH", calculateTotalValue());
    displayLowStock();
  } finally {
    rl.close();
  }
}
main