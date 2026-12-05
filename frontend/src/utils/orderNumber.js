/**
 * Normalize an order number for display and lookup by removing any leading '#' prefix
 * while preserving historical order records in MongoDB untouched.
 */
export const formatOrderNumber = (orderNumber) => {
  if (!orderNumber) return '';
  return String(orderNumber).trim().replace(/^#+/, '');
};
