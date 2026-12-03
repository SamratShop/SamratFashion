export const BLOCKED_COOKIE_SIGNIN_MESSAGE =
  "Sign-in didn't stick — your browser is blocking sign-in cookies. Allow cookies for virasatclub.com and try again.";

export interface GoogleSessionDependencies<TUser> {
  postGoogleAuth: () => Promise<{
    data?: { success?: boolean; data?: { user?: TUser } };
  }>;
  fetchSessionUser: () => Promise<{
    data?: { data?: { user?: TUser } };
  }>;
  setUser: (user: TUser) => void;
  navigate: (target: string) => void;
  resolveRedirect: (user?: TUser) => string;
}

export type GoogleSessionVerificationResult =
  | { ok: true }
  | { ok: false; reason: "NO_SUCCESS" | "COOKIE_BLOCKED"; message?: string };

/**
 * Completes Google sign-in only after verifying with `/auth/me` that the
 * browser persisted the httpOnly session cookie, preventing a silent
 * login -> /account -> 401 -> /login redirect loop.
 */
export async function completeGoogleSignInWithSessionCheck<TUser>(
  deps: GoogleSessionDependencies<TUser>
): Promise<GoogleSessionVerificationResult> {
  const response = await deps.postGoogleAuth();
  if (!response.data?.success) {
    return { ok: false, reason: "NO_SUCCESS" };
  }

  let verifiedUser: TUser | undefined;
  try {
    const meResponse = await deps.fetchSessionUser();
    verifiedUser = meResponse.data?.data?.user;
  } catch {
    verifiedUser = undefined;
  }

  if (!verifiedUser) {
    return {
      ok: false,
      reason: "COOKIE_BLOCKED",
      message: BLOCKED_COOKIE_SIGNIN_MESSAGE,
    };
  }

  deps.setUser(verifiedUser);
  deps.navigate(deps.resolveRedirect(verifiedUser));
  return { ok: true };
}
