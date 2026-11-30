import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { connectDB } from '@/lib/db';
import { User } from '@/models/User';
import { Device } from '@/models/Device';
import { License } from '@/models/License';
import { authenticateRequest } from '@/lib/auth';
import { logAuditEvent } from '@/lib/audit';
import { syncCompanyDeviceSeats, withDeviceSeatLock } from '@/lib/device-seats';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (auth.error || !auth.user?.companyId) {
      return NextResponse.json({ error: auth.error || 'An authenticated company account is required.' }, { status: auth.status || 401 });
    }

    const body = await req.json();
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken : '';
    if (!/^[a-f0-9-]{36}$/i.test(deviceId) || (refreshToken && refreshToken.length > 4096)) {
      return NextResponse.json({ error: 'A valid Android device ID and refresh token are required.' }, { status: 400 });
    }

    await connectDB();
    const license = await License.findOne({ companyId: auth.user.companyId }).select('_id');
    if (!license) {
      return NextResponse.json({ error: 'This Android device is not active for the signed-in account.' }, { status: 403 });
    }

    const signOut = await withDeviceSeatLock(license._id, async (lockedLicense) => {
      const device = await Device.findOne({
        companyId: auth.user!.companyId,
        userId: auth.user!.id,
        deviceId,
        platform: 'android',
        status: 'active',
      });
      if (!device) return null;

      if (refreshToken) {
        const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await User.updateOne(
          { _id: auth.user!.id, 'refreshTokens.tokenHash': tokenHash },
          { $pull: { refreshTokens: { tokenHash } } },
        );
      }

      device.status = 'offline';
      await device.save();
      lockedLicense.occupiedSeats = await syncCompanyDeviceSeats(auth.user!.companyId!);
      return { deviceName: device.deviceName };
    });
    if (!signOut) {
      return NextResponse.json({ error: 'The device is inactive or its license is busy. Please retry sign-out.' }, { status: 409 });
    }

    await logAuditEvent({
      companyId: auth.user.companyId,
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: 'ANDROID_DEVICE_SIGNED_OUT',
      entityType: 'Device',
      entityId: deviceId,
      details: { deviceId, deviceName: signOut.deviceName, platform: 'android' },
      req,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[MobileLogout] Could not revoke Android refresh token:', error);
    return NextResponse.json({ error: 'Could not complete Android sign-out.' }, { status: 500 });
  }
}
