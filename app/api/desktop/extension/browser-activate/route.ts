import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/db';
import { BrowserExtensionSession } from '@/models/BrowserExtensionSession';
import { Device } from '@/models/Device';
import { License } from '@/models/License';
import { User } from '@/models/User';
import { Company } from '@/models/Company';
import { Membership } from '@/models/Membership';
import { SecurityPolicy } from '@/models/SecurityPolicy';
import { Subscription } from '@/models/Subscription';
import {
  calculateCompanyDeviceSeats,
  getSeatsForDeviceCount,
  syncCompanyDeviceSeats,
  withDeviceSeatLock,
} from '@/lib/device-seats';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  });
}

export async function POST(req: NextRequest) {
  try {
    await connectDB();
    const value: unknown = await req.json().catch(() => null);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return jsonResponse({ error: 'Enter your company license key.' }, 400);
    }

    const body = value as Record<string, unknown>;
    const licenseKey = typeof body.licenseKey === 'string' ? body.licenseKey.trim() : '';
    const installationId = typeof body.installationId === 'string' ? body.installationId : '';
    const browser = body.browser === 'edge' ? 'edge' : body.browser === 'chrome' ? 'chrome' : null;
    const platform = body.platform === 'windows' ? 'windows' : body.platform === 'macos' || body.platform === undefined
      ? 'macos'
      : null;
    if (
      !licenseKey || licenseKey.length > 100 ||
      !/^[0-9a-f-]{36}$/i.test(installationId) ||
      !browser ||
      !platform
    ) {
      return jsonResponse({ error: 'Enter a valid company license key and use Chrome or Edge on Windows or macOS.' }, 400);
    }

    const deviceId = `${platform === 'windows' ? 'WIN' : 'MAC'}-BROWSER-EXT-${installationId.toLowerCase()}`;
    const license = await License.findOne({ licenseKey: licenseKey.toUpperCase() });
    if (!license || license.status !== 'active' || license.expiresAt <= new Date()) {
      return jsonResponse({ error: 'This company license key is invalid, inactive, or expired.' }, 403);
    }
    const company = await Company.findOne({ _id: license.companyId, status: 'active' });
    if (!company) return jsonResponse({ error: 'The company workspace is inactive.' }, 403);

    const subscription = await Subscription.findOne({ companyId: license.companyId });
    if (subscription) {
      const activeStatus = subscription.status === 'active' || subscription.status === 'trialing';
      const canceledButPaid = subscription.status === 'canceled' &&
        subscription.cancelAtPeriodEnd &&
        subscription.currentPeriodEnd > new Date();
      if ((!activeStatus && !canceledButPaid) || subscription.currentPeriodEnd <= new Date()) {
        return jsonResponse({ error: 'The company subscription is inactive or expired.' }, 403);
      }
    }

    const adminMembership = await Membership.findOne({
      companyId: license.companyId,
      role: 'company_admin',
      status: 'active',
    });
    const user = adminMembership
      ? await User.findOne({
          _id: adminMembership.userId,
          companyId: license.companyId,
          role: 'company_admin',
          isActive: true,
        })
      : null;
    if (!user || !adminMembership) {
      return jsonResponse({ error: 'No active company administrator is available for this license.' }, 403);
    }

    const existingSession = await BrowserExtensionSession.findOne({
      browserInstallationId: installationId,
    });
    if (
      existingSession &&
      (existingSession.adminRevoked ||
        existingSession.companyId.toString() !== license.companyId.toString() ||
        existingSession.userId.toString() !== user._id.toString())
    ) {
      return jsonResponse({
        error: 'This browser is already registered or was disabled by your company administrator. Contact your administrator.',
      }, 409);
    }

    const activation = await withDeviceSeatLock(license._id, async (lockedLicense) => {
      const existingDevice = await Device.findOne({
        companyId: license.companyId,
        userId: user!._id,
        deviceId,
      });
      if (existingDevice?.status === 'revoked' && (!existingSession || existingSession.adminRevoked)) {
        return { error: 'This browser device was revoked by your company administrator.', status: 403 };
      }
      const activeDeviceCount = await Device.countDocuments({
        companyId: license.companyId,
        userId: user!._id,
        status: 'active',
      });
      const occupiedSeats = await calculateCompanyDeviceSeats(license.companyId);
      const nextOccupiedSeats = occupiedSeats + (
        existingDevice?.status === 'active'
          ? 0
          : getSeatsForDeviceCount(activeDeviceCount + 1) - getSeatsForDeviceCount(activeDeviceCount)
      );
      if (nextOccupiedSeats > lockedLicense.seatLimit) {
        return { error: 'No device license capacity available. Each two active devices use one license seat.', status: 403 };
      }

      const device = existingDevice || new Device({
        companyId: license.companyId,
        userId: user!._id,
        deviceId,
        deviceName: `${browser === 'chrome' ? 'Chrome' : 'Edge'} browser`,
        platform: `${platform === 'windows' ? 'windows' : 'macos'}-browser-extension`,
        osVersion: `${platform === 'windows' ? 'Windows' : 'macOS'} browser extension`,
        appVersion: '1.0.0',
      });
      device.status = 'active';
      device.revokedAt = undefined;
      await device.save();
      if (!user!.hasLicenseSeat || !adminMembership!.hasSeat) {
        user!.hasLicenseSeat = true;
        adminMembership!.hasSeat = true;
        await Promise.all([user!.save(), adminMembership!.save()]);
      }
      lockedLicense.occupiedSeats = await syncCompanyDeviceSeats(license.companyId);
      return { device, status: 200 };
    });
    if (!activation) {
      return jsonResponse({ error: 'Device license allocation is busy. Please retry activation.' }, 409);
    }
    if ('error' in activation) return jsonResponse({ error: activation.error }, activation.status);
    const device = activation.device;

    const now = new Date();
    const sessionToken = crypto.randomBytes(32).toString('base64url');
    const sessionExpiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    const sessionData = {
      companyId: license.companyId,
      userId: user._id,
      desktopDeviceId: device.deviceId,
      browserInstallationId: installationId,
      browser,
      status: 'active' as const,
      sessionTokenHash: crypto.createHash('sha256').update(sessionToken).digest('hex'),
      sessionExpiresAt,
      lastHeartbeatAt: now,
      activatedAt: now,
      revokedAt: undefined,
      adminRevoked: false,
      pairingCodeHash: undefined,
      pairingExpiresAt: undefined,
    };

    const session = existingSession
      ? await BrowserExtensionSession.findOneAndUpdate(
          { _id: existingSession._id, browserInstallationId: installationId },
          {
            $set: sessionData,
            $unset: { pairingCodeHash: 1, pairingExpiresAt: 1 },
          },
          { new: true }
        )
      : await BrowserExtensionSession.create(sessionData);
    if (!session) {
      return jsonResponse({ error: 'Browser activation changed during setup. Please try again.' }, 409);
    }

    return jsonResponse({
      status: 'protection_active',
      sessionToken,
      expiresAt: sessionExpiresAt.toISOString(),
      offlineGraceHours: license.offlineGraceHours || 72,
      policy: await SecurityPolicy.findOne({ companyId: license.companyId }),
    });
  } catch (error) {
    console.error('[ExtensionBrowserActivation] Could not activate browser:', error);
    return jsonResponse({ error: 'Could not activate this browser.' }, 500);
  }
}
