const productName = "Body Lotion";
let price = 250;
let quantitySolid = 8;
let stockRemaining = 0;
let total = price * quantitySolid;
let discountRate = 0.10; // 10% discount
let discountAmount = total * discountRate;
let discountedTotal = total - discountAmount;
console.log("Product:" , productName);
console.log("Price:", price);
console.log("Quantity Solid:", quantitySolid);
console.log("Total Sales:", total);
console.log("Discount:", discountRate * 100 + "%");
console.log("Discount Amount:", discountAmount);
console.log("Discounted Total:", discountedTotal);

if (stockRemaining > 0) {
    console.log("Stock Status: Available");
} else {
    console.log("Stock Status: Out of Stock");
}
if (total >= 2000) {
    discountedTotal = total - (total * discountRate);
    console.log("You have received a discount of 10%!");
} else {
    console.log("No discount applied.");
}