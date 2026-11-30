import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/db';
import { authenticateRequest, enforceTenant } from '@/lib/auth';
import { AuditLog } from '@/models/AuditLog';
import { SecurityEvent } from '@/models/SecurityEvent';

const ANDROID_SESSION_ACTIONS = [
  'ANDROID_DEVICE_ACTIVATED',
  'ANDROID_DEVICE_SESSION_STARTED',
  'ANDROID_DEVICE_ACCOUNT_SWITCHED',
  'ANDROID_DEVICE_SIGNED_OUT',
];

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
    const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get('limit')) || 100, 1), 200);
    const [securityEvents, sessionEvents] = await Promise.all([
      SecurityEvent.find({
        companyId: tenant.companyId,
        sourcePlatform: 'android',
      })
        .sort({ timestamp: -1 })
        .limit(limit)
        .lean(),
      AuditLog.find({
        companyId: tenant.companyId,
        action: { $in: ANDROID_SESSION_ACTIONS },
      })
        .sort({ timestamp: -1 })
        .limit(limit)
        .lean(),
    ]);

    const events = [
      ...securityEvents.map((event) => ({
        id: event._id.toString(),
        kind: event.eventType === 'prompt_submission' ? 'prompt_submission' : 'security_detection',
        timestamp: event.timestamp,
        userName: event.userName,
        userEmail: event.userEmail,
        deviceId: event.deviceId,
        deviceName: event.deviceName,
        targetApp: event.targetApp,
        riskLevel: event.riskLevel,
        ruleName: event.ruleName,
        category: event.category || null,
        actionTaken: event.actionTaken,
        redactedPreview: event.redactedPreview,
        explanation: event.explanation,
      })),
      ...sessionEvents.map((event) => ({
        id: event._id.toString(),
        kind: event.action,
        timestamp: event.timestamp,
        userName: typeof event.details?.newUserEmail === 'string'
          ? event.details.newUserEmail
          : event.actorEmail,
        userEmail: event.actorEmail,
        deviceId: event.entityId || event.details?.deviceId || '',
        deviceName: event.details?.deviceName || 'Android device',
        targetApp: 'LeakGaurd Android',
        riskLevel: null,
        ruleName: event.action.replaceAll('_', ' ').toLowerCase(),
        category: null,
        actionTaken: null,
        redactedPreview: null,
        explanation: event.action === 'ANDROID_DEVICE_ACCOUNT_SWITCHED'
          ? `Account switched from ${event.details?.previousUserEmail || 'previous user'} to ${event.details?.newUserEmail || event.actorEmail}.`
          : `Android account activity by ${event.actorEmail}.`,
        previousUserEmail: event.details?.previousUserEmail || null,
      })),
    ].sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime())
      .slice(0, limit);

    return NextResponse.json({ events, total: events.length });
  } catch (error) {
    console.error('[AndroidActivity] Could not load Android activity:', error);
    return NextResponse.json({ error: 'Could not load Android activity.' }, { status: 500 });
  }
}
