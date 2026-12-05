import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { authenticateRequest, enforceTenant } from '@/lib/auth';
import { connectDB } from '@/lib/db';
import { logAuditEvent } from '@/lib/audit';
import { Device } from '@/models/Device';

const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export async function PUT(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (auth.error || !auth.user) {
      return NextResponse.json({ error: auth.error }, { status: auth.status || 401 });
    }

    const tenant = enforceTenant(
      auth.user,
      req.headers.get('x-company-id') || req.nextUrl.searchParams.get('companyId'),
    );
    if (tenant.error || !tenant.companyId) {
      return NextResponse.json({ error: tenant.error }, { status: tenant.status || 403 });
    }

    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid AI site block configuration.' }, { status: 400 });
    }
    const deviceIds = body?.deviceIds;
    const domains = body?.domains;
    const protectedBrowserAllowEmails = body?.protectedBrowserAllowEmails ?? [];
    const schedule = body?.schedule;
    if (
      !Array.isArray(deviceIds) ||
      deviceIds.length > 500 ||
      deviceIds.some((id: unknown) => typeof id !== 'string' || !mongoose.isValidObjectId(id)) ||
      !Array.isArray(domains) ||
      domains.length > 20 ||
      domains.some((domain: unknown) =>
        typeof domain !== 'string' || domain.length > 253 || !DOMAIN_PATTERN.test(domain),
      ) ||
      !Array.isArray(protectedBrowserAllowEmails) ||
      protectedBrowserAllowEmails.length > 100 ||
      protectedBrowserAllowEmails.some((email: unknown) =>
        typeof email !== 'string' || email.length > 254 || !EMAIL_PATTERN.test(email.trim()),
      ) ||
      !schedule ||
      typeof schedule.enabled !== 'boolean' ||
      !Array.isArray(schedule.workDays) ||
      schedule.workDays.length > 7 ||
      schedule.workDays.some((day: unknown) =>
        typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 7,
      ) ||
      typeof schedule.startTime !== 'string' ||
      !TIME_PATTERN.test(schedule.startTime) ||
      typeof schedule.endTime !== 'string' ||
      !TIME_PATTERN.test(schedule.endTime) ||
      typeof schedule.timezone !== 'string' ||
      schedule.timezone.length > 100
    ) {
      return NextResponse.json({ error: 'Invalid AI site block configuration.' }, { status: 400 });
    }

    const uniqueDeviceIds = Array.from(new Set(deviceIds as string[]));
    const uniqueDomains = Array.from(new Set((domains as string[]).map((domain) => domain.toLowerCase())));
    const uniqueProtectedBrowserAllowEmails = Array.from(new Set(
      (protectedBrowserAllowEmails as string[]).map((email) => email.trim().toLowerCase()),
    ));
    if (uniqueProtectedBrowserAllowEmails.length > 0 && (uniqueDeviceIds.length === 0 || uniqueDomains.length === 0)) {
      return NextResponse.json({ error: 'Select AI sites and devices before allowing protected-browser access by email.' }, { status: 400 });
    }

    let timezone: string;
    try {
      timezone = new Intl.DateTimeFormat('en-US', { timeZone: schedule.timezone }).resolvedOptions().timeZone;
    } catch {
      return NextResponse.json({ error: 'Choose a valid schedule timezone.' }, { status: 400 });
    }

    await connectDB();
    const companyId = tenant.companyId;
    const activeWindows = await Device.find({
      companyId,
      _id: { $in: uniqueDeviceIds },
      status: 'active',
      platform: { $in: ['win32', 'windows'] },
    }).select('_id deviceId deviceName userId').populate('userId', 'email').lean();
    if (activeWindows.length !== uniqueDeviceIds.length) {
      return NextResponse.json({ error: 'Select only active, configured Windows devices in this company.' }, { status: 400 });
    }
    const selectedDeviceEmails = new Set(
      activeWindows
        .map((device: any) => device.userId?.email)
        .filter((email: unknown): email is string => typeof email === 'string')
        .map((email: string) => email.trim().toLowerCase()),
    );
    if (uniqueProtectedBrowserAllowEmails.some((email) => !selectedDeviceEmails.has(email))) {
      return NextResponse.json({
        error: 'Each allowed email must belong to an employee assigned to one of the selected devices.',
      }, { status: 400 });
    }

    const aiSiteBlock = {
      enabled: uniqueDeviceIds.length > 0 && uniqueDomains.length > 0,
      domains: uniqueDomains,
      protectedBrowserAllowEmails: uniqueProtectedBrowserAllowEmails,
      schedule: {
        enabled: schedule.enabled,
        workDays: Array.from(new Set(schedule.workDays as number[])).sort((a, b) => a - b),
        startTime: schedule.startTime,
        endTime: schedule.endTime,
        timezone,
      },
    };

    await Device.updateMany({ companyId }, { $set: { aiSiteBlock: { ...aiSiteBlock, enabled: false } } });
    if (uniqueDeviceIds.length > 0 && uniqueDomains.length > 0) {
      await Device.updateMany(
        { companyId, _id: { $in: uniqueDeviceIds }, status: 'active', platform: { $in: ['win32', 'windows'] } },
        { $set: { aiSiteBlock } },
      );
    }

    await logAuditEvent({
      companyId,
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.role,
      action: 'AI_SITE_BLOCK_POLICY_UPDATED',
      entityType: 'Device',
      entityId: companyId.toString(),
      details: {
        deviceIds: activeWindows.map((device) => device.deviceId),
        domains: uniqueDomains,
        protectedBrowserAllowEmails: uniqueProtectedBrowserAllowEmails,
        schedule: aiSiteBlock.schedule,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      deviceIds: activeWindows.map((device) => device._id.toString()),
      domains: uniqueDomains,
      protectedBrowserAllowEmails: uniqueProtectedBrowserAllowEmails,
      schedule: aiSiteBlock.schedule,
    });
  } catch (error) {
    console.error('[AI site block policy] Update failed:', error);
    return NextResponse.json({ error: 'Could not save AI site block policy.' }, { status: 500 });
  }
}
