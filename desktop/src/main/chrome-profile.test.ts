import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  findChromeProfileDirectory,
  prepareProtectedChromeProfile,
} from './chrome-profile';

describe('protected Chrome profile preparation', () => {
  let tempDirectory: string;

  beforeEach(async () => {
    tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'leakgaurd-chrome-profile-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDirectory, { recursive: true, force: true });
  });

  test('matches the approved email case-insensitively and rejects path-like profile names', () => {
    expect(findChromeProfileDirectory({
      profile: {
        info_cache: {
          Default: { user_name: 'Employee@example.com' },
          '../outside': { user_name: 'employee@example.com' },
        },
      },
    }, ' employee@EXAMPLE.com ')).toBe('Default');
    expect(findChromeProfileDirectory({
      profile: {
        last_used: 'Profile 2',
        info_cache: {
          Default: { user_name: 'employee@example.com' },
          'Profile 2': { user_name: 'employee@example.com' },
        },
      },
    }, 'employee@example.com')).toBe('Profile 2');
    expect(findChromeProfileDirectory({ profile: { info_cache: {} } }, 'employee@example.com')).toBeNull();
  });

  test('copies only the selected Chrome profile and retains its sign-in metadata', async () => {
    const chromeDirectory = path.join(tempDirectory, 'chrome-user-data');
    const protectedDirectory = path.join(tempDirectory, 'protected', 'chrome');
    const selectedProfile = path.join(chromeDirectory, 'Profile 2');
    const otherProfile = path.join(chromeDirectory, 'Default');
    await fs.mkdir(path.join(selectedProfile, 'Network'), { recursive: true });
    await fs.mkdir(otherProfile, { recursive: true });
    await fs.mkdir(path.join(selectedProfile, 'Cache'), { recursive: true });
    await fs.writeFile(path.join(selectedProfile, 'Network', 'Cookies'), 'selected-session');
    await fs.writeFile(path.join(selectedProfile, 'Cache', 'data'), 'cache');
    await fs.writeFile(path.join(otherProfile, 'Preferences'), 'other-profile');
    await fs.writeFile(path.join(chromeDirectory, 'Local State'), JSON.stringify({
      os_crypt: { encrypted_key: 'kept-for-the-same-Windows-user' },
      profile: {
        info_cache: {
          'Profile 2': { user_name: 'employee@example.com' },
          Default: { user_name: 'other@example.com' },
        },
        profiles_order: ['Default', 'Profile 2'],
        last_used: 'Default',
      },
    }));

    const result = await prepareProtectedChromeProfile(
      chromeDirectory,
      protectedDirectory,
      'employee@example.com',
      () => false,
    );

    expect(result.profileDirectory).toBe('Profile 2');
    expect(await fs.readFile(path.join(protectedDirectory, 'Profile 2', 'Network', 'Cookies'), 'utf8')).toBe('selected-session');
    await expect(fs.access(path.join(protectedDirectory, 'Profile 2', 'Cache'))).rejects.toThrow();
    await expect(fs.access(path.join(protectedDirectory, 'Default'))).rejects.toThrow();
    const copiedState = JSON.parse(await fs.readFile(path.join(protectedDirectory, 'Local State'), 'utf8'));
    expect(copiedState.os_crypt.encrypted_key).toBe('kept-for-the-same-Windows-user');
    expect(Object.keys(copiedState.profile.info_cache)).toEqual(['Profile 2']);
    expect(copiedState.profile.last_used).toBe('Profile 2');
  });

  test('does not copy an active Chrome profile or overwrite an existing protected copy', async () => {
    const chromeDirectory = path.join(tempDirectory, 'chrome-user-data');
    const protectedDirectory = path.join(tempDirectory, 'protected', 'chrome');
    await fs.mkdir(path.join(chromeDirectory, 'Default'), { recursive: true });
    await fs.writeFile(path.join(chromeDirectory, 'Local State'), JSON.stringify({
      profile: { info_cache: { Default: { user_name: 'employee@example.com' } } },
    }));

    await expect(prepareProtectedChromeProfile(
      chromeDirectory,
      protectedDirectory,
      'employee@example.com',
      () => true,
    )).rejects.toThrow('Close all Chrome windows');
    await expect(fs.access(protectedDirectory)).rejects.toThrow();
  });

  test('reuses a valid protected copy even if the original Chrome is open', async () => {
    const chromeDirectory = path.join(tempDirectory, 'chrome-user-data');
    const protectedDirectory = path.join(tempDirectory, 'protected', 'chrome');
    await fs.mkdir(path.join(chromeDirectory, 'Default'), { recursive: true });
    await fs.mkdir(path.join(protectedDirectory, 'Default'), { recursive: true });
    const state = {
      profile: { info_cache: { Default: { user_name: 'employee@example.com' } } },
    };
    await fs.writeFile(path.join(chromeDirectory, 'Local State'), JSON.stringify(state));
    await fs.writeFile(path.join(protectedDirectory, 'Local State'), JSON.stringify(state));

    await expect(prepareProtectedChromeProfile(
      chromeDirectory,
      protectedDirectory,
      'employee@example.com',
      () => true,
    )).resolves.toEqual({
      userDataDirectory: protectedDirectory,
      profileDirectory: 'Default',
    });
  });
});
