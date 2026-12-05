import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'Message must belong to a conversation'],
      index: true,
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Message must have an authenticated sender'],
      index: true,
    },
    senderRole: {
      type: String,
      enum: {
        values: ['customer', 'admin'],
        message: 'Sender role must be customer or admin',
      },
      required: true,
    },
    message: {
      type: String,
      required: [true, 'Message content is required'],
      trim: true,
      minlength: [1, 'Message cannot be empty'],
      maxlength: [2000, 'Message cannot exceed 2000 characters'],
    },
    clientMessageId: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index for fast paginated message retrieval per conversation
messageSchema.index({ conversation: 1, createdAt: -1 });

// Compound index for efficient unread marking
messageSchema.index({ conversation: 1, senderRole: 1, isRead: 1 });

// Idempotency partial unique index to prevent duplicate message creation on retries/reconnects
messageSchema.index(
  { conversation: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      clientMessageId: { $type: 'string' },
    },
    name: 'unique_client_message_id_per_conversation',
  }
);

export const Message = mongoose.model('Message', messageSchema);
