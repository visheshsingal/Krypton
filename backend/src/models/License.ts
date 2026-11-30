import mongoose, { Schema, Document } from 'mongoose';
import { LicenseStatus, SubscriptionPlan } from '@leadgaurd/shared';

export interface ILicense extends Document {
  companyId: mongoose.Types.ObjectId;
  licenseKey: string;
  plan: SubscriptionPlan;
  seatLimit: number;
  occupiedSeats: number;
  status: LicenseStatus;
  maxDevicesPerUser: number;
  offlineGraceHours: number;
  deviceSeatLockToken?: string;
  deviceSeatLockUntil?: Date;
  expiresAt: Date;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const LicenseSchema = new Schema<ILicense>(
  {
    companyId: {
      type: Schema.Types.ObjectId,
      ref: 'Company',
      required: true,
      index: true,
    },
    licenseKey: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    plan: {
      type: String,
      enum: ['starter', 'business', 'enterprise'],
      default: 'starter',
      required: true,
    },
    seatLimit: {
      type: Number,
      required: true,
      min: 1,
      default: 5,
    },
    occupiedSeats: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'expired', 'revoked'],
      default: 'active',
      index: true,
    },
    maxDevicesPerUser: {
      type: Number,
      default: 2,
      min: 1,
    },
    offlineGraceHours: {
      type: Number,
      default: 72,
      min: 1,
    },
    deviceSeatLockToken: {
      type: String,
      select: false,
    },
    deviceSeatLockUntil: {
      type: Date,
      select: false,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

export const License = mongoose.model<ILicense>('License', LicenseSchema);
