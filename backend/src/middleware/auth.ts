import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { AppError } from "../utils/AppError";
import { getJwtAccessSecret } from "../config/env";
import { User, UserRole, UserStatus } from "../models/User";

interface JwtPayload {
  sub: string;
  role: string;
  tokenVersion?: number;
  authTime?: number;
  iat: number;
  exp: number;
}

/**
 * Single verification helper:
 * - Privileged accounts (ADMIN, SUPER_ADMIN) MUST always have verified email.
 * - Customer accounts may satisfy verification via verified email OR verified mobile.
 */
export const isVerified = (user: { emailVerified?: boolean; phoneVerified?: boolean; role?: string }): boolean => {
  if (user.role && user.role !== UserRole.CUSTOMER) {
    return Boolean(user.emailVerified);
  }
  return Boolean(user.emailVerified || user.phoneVerified);
};

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    let token: string | undefined = undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.split(" ")[1];
    } else if (req.cookies && (req.cookies.accessToken || req.cookies.token)) {
      token = req.cookies.accessToken || req.cookies.token;
    }
    if (!token) {
      if (!req.cookies?.refreshToken) {
        res.setHeader("X-Session-Refreshable", "false");
      }
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }
    // Pin the algorithm so an attacker cannot slip in a "none" or asymmetric algorithm.
    const decoded = jwt.verify(token, getJwtAccessSecret(), { algorithms: ["HS256"] }) as JwtPayload;

    // Load the user document so status changes (SUSPENDED / DISABLED) and token revocation take effect immediately
    const user = await User.findById(decoded.sub).select("_id role status emailVerified phoneVerified tokenVersion customRoleId");

    if (!user) {
      return next(new AppError("Invalid token", 401, "UNAUTHORIZED"));
    }
    if (user.status !== UserStatus.ACTIVE) {
      // Do not disclose the exact reason to a stale-token caller.
      return next(new AppError("Session is no longer available", 401, "UNAUTHORIZED"));
    }

    // N-M10: Token version invalidation (logout-all, password reset)
    if ((decoded.tokenVersion ?? 0) !== (user?.tokenVersion ?? 0)) {
      return next(new AppError("Session is no longer valid. Please log in again.", 401, "UNAUTHORIZED"));
    }

    // N-M9: Enforce verification on sensitive state-mutating (write) endpoints
    // Match against normalized baseUrl + path (never originalUrl, which includes query string).
    const isWrite = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase());
    const normalizedBase = (req.baseUrl || "").toLowerCase();
    const normalizedPath = (req.path || "").toLowerCase();
    const fullPathname = `${normalizedBase}${normalizedPath}`;
    const isSegmentMatch = (prefix: string) =>
      fullPathname === prefix || fullPathname.startsWith(`${prefix}/`);
    const isExempt =
      isSegmentMatch("/api/auth") ||
      isSegmentMatch("/auth") ||
      isSegmentMatch("/api/cart") ||
      isSegmentMatch("/cart") ||
      isSegmentMatch("/api/wishlist") ||
      isSegmentMatch("/wishlist") ||
      normalizedPath.endsWith("/verify") ||
      normalizedPath.endsWith("/resend") ||
      normalizedPath === "/logout";

    const isPrivilegedUnverified = user.role !== UserRole.CUSTOMER && !isVerified(user);
    if (!isExempt && (isPrivilegedUnverified || (isWrite && !isVerified(user)))) {
      return next(
        new AppError(
          "Please verify your email address before performing this action.",
          403,
          "EMAIL_NOT_VERIFIED"
        )
      );
    }

    (req as any).user = {
      id: user._id.toString(),
      _id: user._id,
      role: user.role,
      emailVerified: Boolean(user.emailVerified),
      phoneVerified: Boolean(user.phoneVerified),
      customRoleId: (user as any).customRoleId || null,
      authTime: typeof decoded.authTime === "number" ? decoded.authTime : undefined,
      tokenIssuedAt: decoded.iat,
    };

    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return next(new AppError("Token expired", 401, "TOKEN_EXPIRED"));
    }
    return next(new AppError("Invalid token", 401, "UNAUTHORIZED"));
  }
};
export const optionalAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    let token: string | undefined = undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.split(" ")[1];
    } else if (req.cookies && (req.cookies.accessToken || req.cookies.token)) {
      token = req.cookies.accessToken || req.cookies.token;
    }
    if (!token) {
      return next();
    }

    try {
      const decoded = jwt.verify(token, getJwtAccessSecret(), { algorithms: ["HS256"] }) as JwtPayload;
      const user = await User.findById(decoded.sub).select("_id role status tokenVersion");
      const tokenVersionValid =
        (decoded.tokenVersion ?? 0) === (user?.tokenVersion ?? 0);
      if (user && user.status === UserStatus.ACTIVE && tokenVersionValid) {
        (req as any).user = {
          id: user._id.toString(),
          _id: user._id,
          role: user.role,
        };
      }
    } catch {
      // Invalid or expired token - proceed as guest
    }

    next();
  } catch {
    next();
  }
};

export const requireRole = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const userRole = (req as any).user?.role;
    
    if (!userRole) {
      return next(new AppError("Not authenticated", 401, "UNAUTHORIZED"));
    }

    if (!roles.includes(userRole)) {
      return next(new AppError("You do not have permission to perform this action", 403, "FORBIDDEN"));
    }

    next();
  };
};
