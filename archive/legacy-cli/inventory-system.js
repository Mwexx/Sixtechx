const products = [
    { name: "Body Lotion", price: 500, stock: 10 },
    { name: "Shampoo", price: 350, stock: 15 },
    { name: "Face Serum", price: 800, stock: 5 },
    { name: "Petroleum Jelly", price: 250, stock: 20 },
    { name: "Hair Oil", price: 400, stock: 0 },
    { name: "Conditioner", price: 600, stock: 7 },
];
let totalStockValue = 0;
let totalItems = 0;

console.log("SIXTECHX INVENTORY");
 for (let product of products) {
    let value = product.price * product.stock;
    totalStockValue += value;
    totalItems += product.stock;

    console.log("-------------------------------");
    console.log("Product: ", product.name);
    console.log("Price: KSH ", product.price);
    console.log("Stock: ", product.stock);
    console.log("Stock Value: KSH ", value);

    if (product.stock === 0) {
        console.log("Status: Out of Stock");
        } else {
        console.log("Status: In Stock");
        }
    }
console.log("\n===== INVENTORY SUMMARY =====");
console.log("Total Products: ", products.length);
console.log("Total Physical Items: ", totalItems);
console.log("Total Inventory Value: KSH ", totalStockValue);

console.log("\n===== LOW STOCK ALERT =====");

for (let product of products) {
    if (product.stock < 10) {
        console.log(product.name, "- Stock: ", product.stock);
    }
}