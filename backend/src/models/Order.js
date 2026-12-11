import mongoose from 'mongoose';

const orderItemSchema = new mongoose.Schema({
  product: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true,
  },
  variantId: {
    type: mongoose.Schema.Types.ObjectId,
    default: null,
  },
  name: { type: String, required: true },
  image: { type: String, required: true },
  variantName: { type: String, default: '' },
  sku: { type: String, default: '' },
  price: { type: Number, required: true, min: 0 },
  quantity: { type: Number, required: true, min: 1 },
  subtotal: { type: Number, required: true, min: 0 },
}, { _id: false });

const orderTimelineSchema = new mongoose.Schema({
  status: { type: String, required: true },
  note: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now },
}, { _id: false });

const paymentTransactionSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['PAYMENT', 'REFUND', 'REVERSAL', 'STATUS_CHANGE'],
    required: true,
  },
  method: {
    type: String,
    enum: ['COD', 'ESEWA'],
    required: true,
  },
  transactionRef: {
    type: String,
    default: '',
    trim: true,
  },
  amount: {
    type: Number,
    required: true,
    min: 0,
  },
  status: {
    type: String,
    enum: ['PENDING', 'PAID', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'],
    required: true,
  },
  idempotencyKey: {
    type: String,
    required: true,
    trim: true,
  },
  note: {
    type: String,
    default: '',
    trim: true,
  },
  recordedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  recordedAt: {
    type: Date,
    default: Date.now,
  },
}, { _id: false });

const orderSchema = new mongoose.Schema({
  orderNumber: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  customer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  items: [orderItemSchema],
  pricing: {
    itemsSubtotal: { type: Number, required: true, min: 0 },
    couponDiscount: { type: Number, default: 0, min: 0 },
    deliveryFee: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
  },
  couponApplied: {
    code: { type: String, default: '' },
    discountType: { type: String, default: '' },
    discountValue: { type: Number, default: 0 },
  },
  shippingAddress: {
    fullName: { type: String, required: true },
    phone: { type: String, required: true },
    province: { type: String, required: true },
    district: { type: String, required: true },
    municipality: { type: String, required: true },
    ward: { type: String, required: true },
    streetAddress: { type: String, required: true },
    landmark: { type: String, default: '' },
  },
  paymentInfo: {
    method: {
      type: String,
      enum: ['COD', 'ESEWA'],
      required: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'PAID', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED'],
      default: 'PENDING',
      index: true,
    },
    transactionId: { type: String, default: '' },
    transactionUuid: { type: String, default: '', index: true },
    paidAmount: { type: Number, default: 0, min: 0 },
    paidAt: { type: Date, default: null },
    confirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    confirmedAt: { type: Date, default: null },
    failureReason: { type: String, default: '' },
    failedAt: { type: Date, default: null },
    refundAmount: { type: Number, default: 0, min: 0 },
    refundStatus: {
      type: String,
      enum: ['NONE', 'PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'FAILED'],
      default: 'NONE',
      index: true,
    },
    refundReference: { type: String, default: '' },
    refundReason: { type: String, default: '' },
    refundedAt: { type: Date, default: null },
    refundedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    paymentStatusUpdatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    paymentStatusUpdatedAt: { type: Date, default: null },
    transactions: {
      type: [paymentTransactionSchema],
      default: [],
    },
  },
  orderStatus: {
    type: String,
    enum: ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED'],
    default: 'PENDING',
    index: true,
  },
  orderTimeline: [orderTimelineSchema],
  customerNote: { type: String, default: '' },
  adminNotes: { type: String, default: '' },
  notifications: {
    customerOrderConfirmationSentAt: { type: Date, default: null },
    adminNewOrderSentAt: { type: Date, default: null },
  },
}, {
  timestamps: true,
});

// NP-SEC-03: Ensure transactionId uniqueness for non-empty payment transactions
orderSchema.index(
  { 'paymentInfo.transactionId': 1 },
  {
    unique: true,
    partialFilterExpression: { 'paymentInfo.transactionId': { $type: 'string', $gt: '' } },
  }
);

orderSchema.index({ 'paymentInfo.status': 1, 'paymentInfo.paidAt': -1 });

export const Order = mongoose.model('Order', orderSchema);
