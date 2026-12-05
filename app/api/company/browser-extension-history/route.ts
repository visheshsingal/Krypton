import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, enforceTenant } from '@/lib/auth';
import { connectDB } from '@/lib/db';
import { BrowserExtensionHistory } from '@/models/BrowserExtensionHistory';
import { BrowserExtensionSession } from '@/models/BrowserExtensionSession';
import { Device } from '@/models/Device';
import { User } from '@/models/User';

const HEARTBEAT_STALE_AFTER_MS = 10 * 60 * 1000;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const NO_HEARTBEAT_LABEL = 'No heartbeat (removed or offline; cause unknown)';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (auth.error || !auth.user) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const explicitCompanyId = req.headers.get('x-company-id') || req.nextUrl.searchParams.get('companyId');
    const tenant = enforceTenant(auth.user, explicitCompanyId);
    if (tenant.error || !tenant.companyId) {
      return NextResponse.json({ error: tenant.error }, { status: tenant.status || 403 });
    }

    await connectDB();
    const companyId = tenant.companyId;
    const detectedAt = new Date();
    const staleBefore = new Date(detectedAt.getTime() - HEARTBEAT_STALE_AFTER_MS);
    const staleSessions = await BrowserExtensionSession.find({
      companyId,
      status: 'active',
      browserInstallationId: { $type: 'string' },
      lastHeartbeatAt: { $lt: staleBefore },
    })
      .select('_id userId desktopDeviceId browser lastHeartbeatAt')
      .lean();

    await Promise.all(staleSessions.map(async (session) => {
      try {
        await BrowserExtensionHistory.updateOne(
          { sessionId: session._id, lastHeartbeatAt: session.lastHeartbeatAt },
          {
            $setOnInsert: {
              companyId,
              sessionId: session._id,
              userId: session.userId,
              desktopDeviceId: session.desktopDeviceId,
              browser: session.browser,
              lastHeartbeatAt: session.lastHeartbeatAt,
              detectedAt,
            },
          },
          { upsert: true },
        );
      } catch (error: any) {
        // A concurrent history check may win the unique session/heartbeat key.
        if (error?.code !== 11000) throw error;
      }
    }));

    const rawLimit = Number.parseInt(req.nextUrl.searchParams.get('limit') || '', 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_LIMIT)
      : DEFAULT_LIMIT;
    const history = await BrowserExtensionHistory.find({ companyId })
      .sort({ detectedAt: -1 })
      .limit(limit)
      .lean();

    const deviceIds = Array.from(new Set(history.map((entry) => entry.desktopDeviceId)));
    const devices = await Device.find({ companyId, deviceId: { $in: deviceIds } })
      .select('deviceId deviceName')
      .lean();
    const deviceNames = new Map(devices.map((device) => [device.deviceId, device.deviceName]));
    const userIds = Array.from(new Set(history.map((entry) => entry.userId.toString())));
    const users = await User.find({ companyId, _id: { $in: userIds } })
      .select('_id name email')
      .lean();
    const usersById = new Map(users.map((user) => [user._id.toString(), { name: user.name, email: user.email }]));

    return NextResponse.json({
      history: history.map((entry) => ({
        id: String(entry._id),
        assignedUser: usersById.get(entry.userId.toString()) || null,
        deviceId: entry.desktopDeviceId,
        deviceName: deviceNames.get(entry.desktopDeviceId) || entry.desktopDeviceId,
        browser: entry.browser,
        lastHeartbeatAt: entry.lastHeartbeatAt.toISOString(),
        detectedAt: entry.detectedAt.toISOString(),
        status: NO_HEARTBEAT_LABEL,
      })),
      heartbeatStaleAfterMs: HEARTBEAT_STALE_AFTER_MS,
    });
  } catch (error: any) {
    console.error('[BrowserExtensionHistory] Could not load history:', error);
    return NextResponse.json({ error: 'Could not load browser extension history.' }, { status: 500 });
  }
}
