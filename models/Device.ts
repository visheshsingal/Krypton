import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IDevice extends Document {
  companyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  deviceId: string;
  deviceName: string;
  platform: string;
  osVersion: string;
  appVersion: string;
  status: 'active' | 'revoked' | 'offline';
  ownership: 'company' | 'personal';
  schedule?: {
    enabled: boolean;
    workDays: number[];
    startTime: string;
    endTime: string;
    timezone: string;
  };
  aiSiteBlock?: {
    enabled: boolean;
    domains: string[];
    protectedBrowserAllowEmails?: string[];
    schedule: {
      enabled: boolean;
      workDays: number[];
      startTime: string;
      endTime: string;
      timezone: string;
    };
  };
  lastHeartbeatAt: Date;
  activatedAt: Date;
  revokedAt?: Date;
  usbMonitoringConsentAt?: Date;
  usbMonitoringConsentVersion?: string;
  createdAt: Date;
  updatedAt: Date;
}

const DeviceSchema = new Schema<IDevice>(
  {
    companyId: {
      type: Schema.Types.ObjectId,
      ref: 'Company',
      required: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    deviceId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    deviceName: {
      type: String,
      required: true,
      trim: true,
    },
    platform: {
      type: String,
      default: 'win32',
    },
    osVersion: {
      type: String,
      default: 'Windows 11',
    },
    appVersion: {
      type: String,
      default: '1.0.0',
    },
    status: {
      type: String,
      enum: ['active', 'revoked', 'offline'],
      default: 'active',
      index: true,
    },
    ownership: {
      type: String,
      enum: ['company', 'personal'],
      default: 'company',
      index: true,
    },
    schedule: {
      enabled: { type: Boolean, default: false },
      workDays: { type: [Number], default: [1, 2, 3, 4, 5] },
      startTime: { type: String, default: '09:00' },
      endTime: { type: String, default: '18:00' },
      timezone: { type: String, default: 'Asia/Kolkata' },
    },
    aiSiteBlock: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    lastHeartbeatAt: {
      type: Date,
      default: Date.now,
    },
    activatedAt: {
      type: Date,
      default: Date.now,
    },
    revokedAt: {
      type: Date,
    },
    usbMonitoringConsentAt: {
      type: Date,
      default: null,
    },
    usbMonitoringConsentVersion: {
      type: String,
      default: null,
      maxlength: 32,
    },
  },
  {
    timestamps: true,
  }
);

DeviceSchema.index({ companyId: 1, deviceId: 1 }, { unique: true });

export const Device: Model<IDevice> =
  mongoose.models.Device || mongoose.model<IDevice>('Device', DeviceSchema);
