import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/db';
import { Device } from '@/models/Device';
import { License } from '@/models/License';
import { SecurityPolicy } from '@/models/SecurityPolicy';
import { Company } from '@/models/Company';
import { authenticateRequest } from '@/lib/auth';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (auth.error || !auth.user || !auth.user.companyId) {
      return NextResponse.json({ error: 'Unauthenticated device' }, { status: 401 });
    }

    await connectDB();
    const body = await req.json();
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      typeof body.deviceId !== 'string' ||
      !body.deviceId.trim() ||
      body.deviceId.length > 200 ||
      (body.appVersion !== undefined && (typeof body.appVersion !== 'string' || body.appVersion.length > 80))
    ) {
      return NextResponse.json({ error: 'Invalid device heartbeat.' }, { status: 400 });
    }
    const { deviceId, appVersion } = body;

    const device = await Device.findOne({ companyId: auth.user.companyId, deviceId });
    if (
      !device ||
      device.status !== 'active' ||
      device.userId.toString() !== auth.user.id
    ) {
      return NextResponse.json(
        {
          valid: false,
          status: device?.status === 'revoked' ? 'revoked' : 'unauthorized',
          message: device?.status === 'revoked'
            ? 'This device registration has been revoked by an administrator.'
            : 'This device is not active or is assigned to another account.',
        },
        { status: 403 }
      );
    }

    const [company, license] = await Promise.all([
      Company.findById(auth.user.companyId),
      License.findOne({ companyId: auth.user.companyId }),
    ]);
    if (!company || company.status !== 'active' || !license || license.status !== 'active' || new Date() > license.expiresAt) {
      return NextResponse.json(
        {
          valid: false,
          status: company?.status === 'suspended' ? 'suspended' : license?.status || 'expired',
          message:
            company?.status !== 'active'
              ? 'Company workspace is inactive.'
              : 'Company license is inactive or expired.',
        },
        { status: 403 }
      );
    }

    device.lastHeartbeatAt = new Date();
    if (appVersion) device.appVersion = appVersion;
    await device.save();

    const policy = await SecurityPolicy.findOne({ companyId: auth.user.companyId });

    return NextResponse.json({
      valid: true,
      status: 'active',
      policy,
      serverTime: new Date().toISOString(),
      license: {
        status: license.status,
        expiresAt: license.expiresAt.toISOString(),
        offlineGraceHours: license.offlineGraceHours || 72,
      },
      ownership: device.ownership || 'company',
      schedule: device.schedule || {
        enabled: false,
        workDays: [1, 2, 3, 4, 5],
        startTime: '09:00',
        endTime: '18:00',
        timezone: 'Asia/Kolkata',
      },
      aiSiteBlock: device.aiSiteBlock || null,
      offlineGraceHours: license.offlineGraceHours || 72,
      nextCheckInMinutes: 60,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
