import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const PROFILE_CACHE_DIRECTORIES = new Set([
  'Cache',
  'Code Cache',
  'DawnCache',
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
]);

type ChromeLocalState = Record<string, unknown> & {
  profile?: Record<string, unknown> & {
    info_cache?: Record<string, Record<string, unknown>>;
  };
};

export type ProtectedChromeProfile = {
  userDataDirectory: string;
  profileDirectory: string;
};

export function findChromeProfileDirectory(localStateValue: unknown, email: string): string | null {
  if (!localStateValue || typeof localStateValue !== 'object' || Array.isArray(localStateValue)) return null;
  const profile = (localStateValue as ChromeLocalState).profile;
  if (!profile || typeof profile !== 'object' || !profile.info_cache || typeof profile.info_cache !== 'object') {
    return null;
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return null;

  const profileDirectories = Object.keys(profile.info_cache);
  const matchingDirectories = profileDirectories.filter((directory) => {
    const info = profile.info_cache?.[directory];
    if (!/^[a-z0-9 _.-]+$/i.test(directory) || path.basename(directory) !== directory) return false;
    if (!info || typeof info !== 'object' || Array.isArray(info)) return false;
    const profileEmail = [info.user_name, info.gaia_name].find((value) => typeof value === 'string');
    return typeof profileEmail === 'string' && profileEmail.trim().toLowerCase() === normalizedEmail;
  });
  if (typeof profile.last_used === 'string' && matchingDirectories.includes(profile.last_used)) {
    return profile.last_used;
  }
  return matchingDirectories[0] || null;
}

function localStateForSingleProfile(state: ChromeLocalState, profileDirectory: string): ChromeLocalState {
  const profile = state.profile;
  const selectedProfile = profile?.info_cache?.[profileDirectory];
  if (!profile || !selectedProfile) throw new Error('The selected Chrome profile metadata is unavailable.');

  return {
    ...state,
    profile: {
      ...profile,
      info_cache: { [profileDirectory]: selectedProfile },
      profiles_order: [profileDirectory],
      last_active_profiles: [profileDirectory],
      last_used: profileDirectory,
    },
  };
}

async function readLocalState(localStatePath: string): Promise<ChromeLocalState> {
  let state: unknown;
  try {
    state = JSON.parse(await fs.readFile(localStatePath, 'utf8'));
  } catch {
    throw new Error('LeakGaurd could not read Chrome profile information. Confirm Chrome is installed and retry.');
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('LeakGaurd could not read Chrome profile information. Confirm Chrome is installed and retry.');
  }
  return state as ChromeLocalState;
}

export async function prepareProtectedChromeProfile(
  chromeUserDataDirectory: string,
  protectedUserDataDirectory: string,
  email: string,
  isChromeRunning: () => boolean,
): Promise<ProtectedChromeProfile> {
  const localStatePath = path.join(chromeUserDataDirectory, 'Local State');
  const localState = await readLocalState(localStatePath);
  const profileDirectory = findChromeProfileDirectory(localState, email);
  if (!profileDirectory) {
    throw new Error('No Chrome profile matches the approved employee email. Sign into that email in Chrome and retry.');
  }

  const sourceProfilePath = path.join(chromeUserDataDirectory, profileDirectory);
  try {
    if (!(await fs.stat(sourceProfilePath)).isDirectory()) {
      throw new Error();
    }
  } catch {
    throw new Error('The Chrome profile for the approved employee email is unavailable.');
  }

  let protectedDirectoryExists = false;
  try {
    protectedDirectoryExists = (await fs.stat(protectedUserDataDirectory)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (protectedDirectoryExists) {
    try {
      const existingState = await readLocalState(path.join(protectedUserDataDirectory, 'Local State'));
      const existingProfileDirectory = findChromeProfileDirectory(existingState, email);
      if (
        existingProfileDirectory === profileDirectory &&
        (await fs.stat(path.join(protectedUserDataDirectory, profileDirectory))).isDirectory()
      ) {
        return { userDataDirectory: protectedUserDataDirectory, profileDirectory };
      }
    } catch {
      throw new Error('The existing protected Chrome profile is incomplete. Contact your administrator.');
    }
    throw new Error('The existing protected Chrome profile does not match the approved email.');
  }

  if (isChromeRunning()) {
    throw new Error('Close all Chrome windows once so LeakGaurd can safely create the protected profile copy, then retry.');
  }

  const parentDirectory = path.dirname(protectedUserDataDirectory);
  await fs.mkdir(parentDirectory, { recursive: true });
  const stagingDirectory = await fs.mkdtemp(path.join(parentDirectory, '.leakgaurd-chrome-profile-'));
  try {
    await fs.cp(sourceProfilePath, path.join(stagingDirectory, profileDirectory), {
      recursive: true,
      errorOnExist: true,
      filter: (sourcePath) => !PROFILE_CACHE_DIRECTORIES.has(path.basename(sourcePath)),
    });
    await fs.writeFile(
      path.join(stagingDirectory, 'Local State'),
      JSON.stringify(localStateForSingleProfile(localState, profileDirectory)),
      'utf8',
    );
    await fs.rename(stagingDirectory, protectedUserDataDirectory);
  } catch (error) {
    await fs.rm(stagingDirectory, { recursive: true, force: true });
    throw new Error(
      `LeakGaurd could not create the protected Chrome profile copy: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { userDataDirectory: protectedUserDataDirectory, profileDirectory };
}
