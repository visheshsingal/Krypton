import mongoose, { Document, Schema } from 'mongoose';

export interface IBrowserExtensionHistory extends Document {
  companyId: mongoose.Types.ObjectId;
  sessionId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  desktopDeviceId: string;
  browser: 'chrome' | 'edge';
  lastHeartbeatAt: Date;
  detectedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const BrowserExtensionHistorySchema = new Schema<IBrowserExtensionHistory>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'BrowserExtensionSession', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    desktopDeviceId: { type: String, required: true, trim: true },
    browser: { type: String, enum: ['chrome', 'edge'], required: true },
    lastHeartbeatAt: { type: Date, required: true },
    detectedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

BrowserExtensionHistorySchema.index({ sessionId: 1, lastHeartbeatAt: 1 }, { unique: true });
BrowserExtensionHistorySchema.index({ companyId: 1, detectedAt: -1 });

export const BrowserExtensionHistory =
  mongoose.models.BrowserExtensionHistory ||
  mongoose.model<IBrowserExtensionHistory>('BrowserExtensionHistory', BrowserExtensionHistorySchema);
