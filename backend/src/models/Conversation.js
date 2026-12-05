import mongoose from 'mongoose';

const conversationSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Conversation must belong to a customer'],
      index: true,
    },
    status: {
      type: String,
      enum: {
        values: ['open', 'pending', 'resolved'],
        message: 'Status must be open, pending, or resolved',
      },
      default: 'open',
      index: true,
    },
    lastMessage: {
      type: String,
      trim: true,
      maxlength: [2000, 'Last message preview cannot exceed 2000 characters'],
      default: '',
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    lastMessageSenderRole: {
      type: String,
      enum: ['customer', 'admin', null],
      default: null,
    },
    unreadByAdmin: {
      type: Number,
      default: 0,
      min: 0,
    },
    unreadByCustomer: {
      type: Number,
      default: 0,
      min: 0,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    resolvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for efficient customer lookup and admin inbox sorting
conversationSchema.index({ customer: 1, updatedAt: -1 });
conversationSchema.index({ status: 1, lastMessageAt: -1 });
conversationSchema.index({ unreadByAdmin: 1, lastMessageAt: -1 });

// Prevent duplicate active (open or pending) conversations for the same customer at the database level
conversationSchema.index(
  { customer: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ['open', 'pending'] },
    },
    name: 'unique_active_conversation_per_customer',
  }
);

export const Conversation = mongoose.model('Conversation', conversationSchema);
