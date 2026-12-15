import { useCallback, useEffect, useRef, useState } from 'react';

import { supabase } from '@/lib/supabase';
import { getAuthStorageDiagnosticCode } from '@/lib/auth-storage';
import { getSignedInUserRole, isInvalidPhotoSyncSession } from '@/services/auth';
import { type UserRole } from '@/types/auth';

type AuthRoutingState = { isLoading: boolean; role: UserRole | null; startupError: string | null };
const STARTUP_TIMEOUT_MS = 15_000;
const STARTUP_ERROR = 'PhotoSync could not restore your sign-in. Check your connection and try again.';

// Subscribe once at the root. Stack.Protected owns every auth transition;
// screens must not replace routes while nested navigators are being removed.
export function useAuthRoutingState() {
  const [state, setState] = useState<AuthRoutingState>({ isLoading: Boolean(supabase), role: null, startupError: null });
  const retryRef = useRef<(() => void) | null>(null);
  const retryStartup = useCallback(() => retryRef.current?.(), []);

  useEffect(() => {
    if (!supabase) return;
    const auth = supabase.auth;

    let isActive = true;
    let checkVersion = 0;
    let bootstrapVersion = 0;
    let authEventVersion = 0;
    let accountId: string | null | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let roleTimer: ReturnType<typeof setTimeout> | undefined;
    let restoring = false;
    let startupFailed = false;

    function clearDeadline() {
      clearTimeout(deadline);
      deadline = undefined;
    }

    function failRestoration() {
      if (!isActive || !restoring) return;
      checkVersion += 1;
      bootstrapVersion += 1;
      clearTimeout(roleTimer);
      clearDeadline();
      accountId = undefined;
      restoring = false;
      startupFailed = true;
      // Keep the persisted session intact. A timeout is not a sign-out.
      setState({ isLoading: false, role: null, startupError: STARTUP_ERROR });
    }

    function startDeadline() {
      if (restoring) return;
      restoring = true;
      deadline = setTimeout(failRestoration, STARTUP_TIMEOUT_MS);
    }

    function finishRestoration(role: UserRole | null) {
      clearDeadline();
      restoring = false;
      startupFailed = false;
      setState({ isLoading: false, role, startupError: null });
    }

    function handleRestoreError(error: unknown) {
      if (isInvalidPhotoSyncSession(error)) acceptSession(null);
      else failRestoration();
    }

    function acceptSession(nextAccountId: string | null) {
      if (!isActive) return;

      if (!nextAccountId) {
        checkVersion += 1;
        clearTimeout(roleTimer);
        accountId = null;
        finishRestoration(null);
        return;
      }

      if (accountId === nextAccountId) return;
      accountId = nextAccountId;
      const requestVersion = ++checkVersion;
      const recovering = startupFailed;
      startupFailed = false;
      startDeadline();
      // Revoke the old account's access without replacing the root navigator.
      setState((previous) => ({ isLoading: previous.isLoading || recovering, role: null, startupError: null }));

      // Supabase calls must run after the auth callback has released its lock.
      clearTimeout(roleTimer);
      roleTimer = setTimeout(() => {
        roleTimer = undefined;
        if (!isActive || requestVersion !== checkVersion) return;
        void Promise.resolve().then(() => getSignedInUserRole()).then((role) => {
          if (isActive && requestVersion === checkVersion) {
            if (role) finishRestoration(role);
            else acceptSession(null);
          }
        }).catch((error: unknown) => {
          if (isActive && requestVersion === checkVersion) handleRestoreError(error);
        });
      }, 0);
    }

    function bootstrap() {
      if (!isActive) return;
      checkVersion += 1;
      const requestVersion = ++bootstrapVersion;
      const eventVersion = authEventVersion;
      clearTimeout(roleTimer);
      clearDeadline();
      restoring = false;
      startupFailed = false;
      accountId = undefined;
      setState({ isLoading: true, role: null, startupError: null });
      startDeadline();
      // Do not depend on INITIAL_SESSION delivery to start the app. A newer
      // auth event always takes precedence over this one-time session snapshot.
      const isCurrent = () => isActive && requestVersion === bootstrapVersion && eventVersion === authEventVersion;
      void Promise.resolve().then(() => {
        if (!isActive || requestVersion !== bootstrapVersion) return;
        return auth.getSession();
      }).then((result) => {
        if (!isCurrent() || !result) return;
        if (result.error) { handleRestoreError(result.error); return; }
        acceptSession(result.data.session?.user.id ?? null);
      }).catch((error: unknown) => { if (isCurrent()) handleRestoreError(error); });
    }

    retryRef.current = bootstrap;
    bootstrap();
    const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
      if (!isActive) return;
      authEventVersion += 1;
      acceptSession(event === 'SIGNED_OUT' ? null : session?.user.id ?? null);
    });

    return () => {
      isActive = false;
      checkVersion += 1;
      bootstrapVersion += 1;
      clearTimeout(roleTimer);
      clearDeadline();
      if (retryRef.current === bootstrap) retryRef.current = null;
      subscription.unsubscribe();
    };
  }, []);

  return { ...state, retryStartup, startupDiagnosticCode: state.startupError ? getAuthStorageDiagnosticCode() : undefined };
}
