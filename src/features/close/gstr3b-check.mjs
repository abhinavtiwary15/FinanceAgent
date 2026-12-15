export const taxHeads = { igst: 'IGST', cgst: 'CGST', sgst_utgst: 'SGST/UTGST', cess: 'Cess' };
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export const formatPaise = value => Number.isSafeInteger(value) ? rupees.format(value / 100) : 'Unavailable';
