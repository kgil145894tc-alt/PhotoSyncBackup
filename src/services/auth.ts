import { supabase } from '@/lib/supabase';
import { normalizeUsername, validateUsername } from '@/services/profile';
import { AuthRedirectRoute, UserRole } from '@/types/auth';

const AUTH_TIMEOUT_MS = 12000;
const PUSH_CLEANUP_TIMEOUT_MS = 2500;
// Email links must also work on devices without the native app installed.
const PASSWORD_RESET_REDIRECT_URL = 'https://kirl123-photosync.expo.app/reset-password';

type AuthResult = {
  message?: string;
  route?: AuthRedirectRoute;
};

export type RegistrationField = 'Username' | 'Email' | 'Password' | 'Confirm Password';
export type RegistrationResult = AuthResult & { field?: RegistrationField };
type SignupError = { code?: string; message?: string; name?: string; status?: number };

export const SIGNUP_SERVER_ERROR = "We couldn't create your account right now. Please try again later.";
const SIGNUP_NETWORK_ERROR = 'Connection problem. Please check your internet connection and try again.';
const SIGNUP_USERNAME_ERROR = 'This username is already taken. Please choose another one.';
const SIGNUP_EMAIL_EXISTS = 'This email is already registered. Please use another email or log in.';
const SIGNUP_INVALID_EMAIL = 'Please enter a valid email address.';
const SIGNUP_WEAK_PASSWORD = 'Your password must meet the required security requirements.';

export async function signInWithPhotoSync(emailInput: string, password: string): Promise<AuthResult> {
  const email = emailInput.trim().toLowerCase();

  if (!email || !password) {
    return { message: 'Please enter your email and password.' };
  }

  if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    return { message: 'Please sign in with your email address or Google.' };
  }

  if (!supabase) {
    return {
      message: 'Supabase is not connected yet. Please check your .env values.',
    };
  }

  const { data, error } = await withTimeout(
    supabase.auth.signInWithPassword({
      email,
      password,
    }),
    'Login is taking too long. Please check your internet connection and Supabase API key.',
  );

  if (error) {
    return { message: getFriendlyAuthMessage(error.message) };
  }

  if (!data.user) {
    return { message: 'Login failed. Please check your Supabase configuration.' };
  }

  const role = await getUserRole(data.user.id);

  return { route: role === 'admin' ? '/photographer' : '/home' };
}

export async function signUpClientAccount({
  email,
  fullName,
  password,
  username,
}: {
  email: string;
  fullName: string;
  password: string;
  username: string;
}): Promise<RegistrationResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedUsername = normalizeUsername(username);
  const usernameError = validateUsername(normalizedUsername);

  if (!fullName.trim() || !normalizedEmail || !password || !normalizedUsername) {
    const field = !fullName.trim() || !normalizedUsername ? 'Username' : !normalizedEmail ? 'Email' : 'Password';
    return { field, message: 'Please complete all required fields.' };
  }

  if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(normalizedEmail)) {
    return { field: 'Email', message: SIGNUP_INVALID_EMAIL };
  }

  if (usernameError) {
    return { field: 'Username', message: usernameError };
  }

  if (password.length < 6) {
    return { field: 'Password', message: SIGNUP_WEAK_PASSWORD };
  }

  if (!supabase) {
    return { message: SIGNUP_SERVER_ERROR };
  }

  const client = supabase;
  const checkUsername = () => client.functions.invoke<{ available: boolean }>('check-signup-username', {
    body: { username: normalizedUsername },
    timeout: AUTH_TIMEOUT_MS,
  });

  try {
    const availability = await checkUsername();
    if (availability.error) return getSignupFailure(availability.error);
    if (availability.data?.available === false) return { field: 'Username', message: SIGNUP_USERNAME_ERROR };
    if (availability.data?.available !== true) return { message: SIGNUP_SERVER_ERROR };

    const { data, error } = await withTimeout(
      client.auth.signUp({
        email: normalizedEmail,
        options: {
          data: {
            full_name: fullName.trim(),
            role: 'client',
            username: normalizedUsername,
          },
        },
        password,
      }),
      SIGNUP_SERVER_ERROR,
    );

    if (error) {
      // Auth masks trigger errors. A winning signup is committed by the time
      // PostgreSQL rejects a concurrent loser on the username unique index.
      if ((error.status === 500 || error.code === 'unexpected_failure') &&
          error.message.trim().toLowerCase() === 'database error saving new user') {
        try {
          const latest = await checkUsername();
          if (!latest.error && latest.data?.available === false) {
            return { field: 'Username', message: SIGNUP_USERNAME_ERROR };
          }
        } catch {
          // Keep the original server error when the follow-up is inconclusive.
        }
      }
      return getSignupFailure(error);
    }

    if (!data.user) return { message: SIGNUP_SERVER_ERROR };

    // The database trigger creates the profile atomically with the auth user.
    return data.session
      ? { route: '/home' }
      : { message: 'Check your email for a confirmation link. If you already have an account, log in instead.' };
  } catch (error) {
    return getSignupFailure(error);
  }
}

function getSignupFailure(error: unknown): RegistrationResult {
  if (typeof error !== 'object' || error === null) return { message: SIGNUP_SERVER_ERROR };
  const { code, message, name, status } = error as SignupError;
  const detail = typeof message === 'string' ? message.trim().toLowerCase() : '';

  if (code === 'user_already_exists' || code === 'email_exists' || detail === 'user already registered') {
    return { field: 'Email', message: SIGNUP_EMAIL_EXISTS };
  }
  if (code === 'email_address_invalid' || detail === 'unable to validate email address: invalid format' ||
      detail === 'invalid email address') {
    return { field: 'Email', message: SIGNUP_INVALID_EMAIL };
  }
  if (code === 'weak_password' || name === 'AuthWeakPasswordError') {
    return { field: 'Password', message: SIGNUP_WEAK_PASSWORD };
  }
  if (code === '23505' && detail.includes('"profiles_username_unique_idx"')) {
    return { field: 'Username', message: SIGNUP_USERNAME_ERROR };
  }
  // Browser fetch errors can also mean a rejected CORS preflight or an
  // unavailable deployment. Only show the connection message when offline.
  if (typeof navigator !== 'undefined' && navigator.onLine === false &&
      (status === 0 || name === 'FunctionsFetchError' ||
        /^(?:typeerror:\s*)?(?:failed to fetch|network request failed|load failed|networkerror when attempting to fetch resource)\.?$/.test(detail))) {
    return { message: SIGNUP_NETWORK_ERROR };
  }
  return { message: SIGNUP_SERVER_ERROR };
}

export async function signOutPhotoSync() {
  if (supabase) {
    const controller = new AbortController();
    try {
      await withTimeout((async () => {
        const { removeCurrentPushNotificationToken } = await import('@/services/push-notifications');
        if (!controller.signal.aborted) {
          await removeCurrentPushNotificationToken({ signal: controller.signal });
        }
      })(), 'Notification cleanup timed out.', PUSH_CLEANUP_TIMEOUT_MS);
    } catch {
      console.warn('Notification cleanup did not finish. Continuing sign-out; server session cleanup will remove its registration.');
    } finally {
      // Abort unfinished cleanup so it cannot reach a later account's session.
      controller.abort();
    }
    const { error } = await supabase.auth.signOut();
    if (error) throw new Error(error.message);
  }
}

export async function getSignedInUserRole(): Promise<UserRole | null> {
  if (!supabase) {
    return null;
  }

  const { data: sessionData, error: sessionError } = await withTimeout(
    supabase.auth.getSession(),
    'Checking your session is taking too long. Please log in again.',
  );
  if (sessionError) throw sessionError;

  if (sessionData.session?.user) {
    return getUserRole(sessionData.session.user.id);
  }

  return null;
}

const invalidSessionCodes = new Set([
  'bad_jwt', 'session_expired', 'session_not_found', 'refresh_token_not_found',
  'refresh_token_already_used', 'user_not_found', 'PGRST301', 'PGRST303',
]);

export function isInvalidPhotoSyncSession(error: unknown) {
  if (typeof error !== 'object' || error === null) return false;
  const { code, name } = error as { code?: string; name?: string };
  return name === 'AuthSessionMissingError' || (typeof code === 'string' && invalidSessionCodes.has(code));
}

export async function sendPasswordResetEmail(email: string, source: 'web' | 'app' = 'web'): Promise<AuthResult> {
  const normalizedEmail = email.trim();

  if (!normalizedEmail) {
    return { message: 'Please enter the email address for your account.' };
  }

  if (!supabase) {
    return {
      message: 'Supabase is not connected yet. Please check your .env values.',
    };
  }

  const { error } = await withTimeout(
    supabase.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo: `${PASSWORD_RESET_REDIRECT_URL}?source=${source}`,
    }),
    'Sending the reset email is taking too long. Please check your internet connection.',
  );

  if (error) {
    return { message: getFriendlyAuthMessage(error.message) };
  }

  return { message: 'Password reset email sent. Please check your inbox.' };
}

export async function createPasswordRecoverySession(url: string): Promise<AuthResult> {
  if (!supabase) {
    return {
      message: 'Supabase is not connected yet. Please check your .env values.',
    };
  }

  const params = getUrlParams(url);
  const errorCode = params.get('error_code') ?? params.get('error');

  if (errorCode) {
    return { message: params.get('error_description') ?? errorCode };
  }

  const code = params.get('code');

  if (code) {
    const { error } = await withTimeout(
      supabase.auth.exchangeCodeForSession(code),
      'Verifying the reset link is taking too long. Please try opening it again.',
    );

    if (error) {
      return { message: getFriendlyAuthMessage(error.message) };
    }

    return {};
  }

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');

  if (accessToken && refreshToken) {
    const { error } = await withTimeout(
      supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      }),
      'Verifying the reset link is taking too long. Please try opening it again.',
    );

    if (error) {
      return { message: getFriendlyAuthMessage(error.message) };
    }

    return {};
  }

  return { message: 'This password reset link is missing its verification code.' };
}

export async function endPasswordRecoverySession(): Promise<void> {
  if (!supabase) return;
  const { error } = await withTimeout(
    supabase.auth.signOut({ scope: 'local' }),
    'Returning to login is taking too long. Please try again.',
  );
  if (error) throw new Error(error.message);
}

export async function updatePasswordFromRecovery(password: string): Promise<AuthResult> {
  if (password.length < 6) {
    return { message: 'Password must be at least 6 characters.' };
  }

  if (!supabase) {
    return {
      message: 'Supabase is not connected yet. Please check your .env values.',
    };
  }

  const { error } = await withTimeout(
    supabase.auth.updateUser({ password }),
    'Updating your password is taking too long. Please check your internet connection.',
  );

  if (error) {
    return { message: getFriendlyAuthMessage(error.message) };
  }

  return { message: 'Password updated. Please log in with your new password.', route: '/login' };
}

async function getUserRole(userId: string): Promise<UserRole> {
  if (!supabase) {
    return 'client';
  }

  const { data, error } = await withTimeout(
    supabase.from('profiles').select('role').eq('id', userId).maybeSingle(),
    'Login succeeded, but checking your role took too long.',
  );
  if (error) throw error;

  return data?.role === 'admin' ? 'admin' : 'client';
}

function withTimeout<T>(promise: PromiseLike<T>, message: string, timeoutMs = AUTH_TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timeoutId);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

function getFriendlyAuthMessage(message: string) {
  const normalizedMessage = message.toLowerCase();

  if (normalizedMessage.includes('email not confirmed')) {
    return 'Please confirm your email before logging in.';
  }

  if (normalizedMessage.includes('invalid login credentials')) {
    return 'Incorrect email or password.';
  }

  if (
    normalizedMessage.includes('already registered') ||
    normalizedMessage.includes('already exists') ||
    normalizedMessage.includes('user already')
  ) {
    return 'This email already has an account. Please log in instead, or reset your password if you cannot access it.';
  }

  if (normalizedMessage.includes('duplicate') || normalizedMessage.includes('unique')) {
    return 'That username is already taken. Please choose another one.';
  }

  if (normalizedMessage.includes('username')) {
    return `${message}. If username setup is missing, run docs/supabase-usernames.sql in Supabase SQL Editor.`;
  }

  return message;
}

function getUrlParams(url: string) {
  const params = new URLSearchParams();

  for (const part of getUrlParameterParts(url)) {
    new URLSearchParams(part).forEach((value, key) => {
      params.set(key, value);
    });
  }

  return params;
}

function getUrlParameterParts(url: string) {
  const parts: string[] = [];
  const queryIndex = url.indexOf('?');
  const hashIndex = url.indexOf('#');

  if (queryIndex >= 0) {
    const queryEnd = hashIndex >= 0 ? hashIndex : url.length;
    parts.push(url.slice(queryIndex + 1, queryEnd));
  }

  if (hashIndex >= 0) {
    const hash = url.slice(hashIndex + 1);
    const hashQueryIndex = hash.indexOf('?');
    parts.push(hashQueryIndex >= 0 ? hash.slice(hashQueryIndex + 1) : hash);
  }

  return parts.filter(Boolean);
}
