import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../../config/db';
import { AppError } from '../../middleware/error';
import { signAuthToken } from '../../utils/jwt';
import type { LoginInput, RegisterInput } from './auth.schema';

const BCRYPT_COST = 12;
// Precomputed dummy hash for constant-time login failure when user email does not exist
const DUMMY_BCRYPT_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6N.y7x9nN1E8l3E1h2E8r1E5p1Q2n1C';

const SAFE_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
} as const;

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface AuthResponse {
  user: SafeUser;
  token: string;
}

/** Register a CUSTOMER account and return safe user fields with a signed JWT. */
export async function registerUser(input: RegisterInput): Promise<AuthResponse> {
  const existing = await prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });

  if (existing) {
    throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);

  const user = await prisma.user.create({
    data: {
      name: input.name,
      email: input.email,
      password: passwordHash,
      role: Role.CUSTOMER,
    },
    select: SAFE_USER_SELECT,
  });

  const token = signAuthToken({ sub: user.id, role: user.role });
  return { user, token };
}

/** Authenticate an existing user by email and password, returning safe user fields and JWT. */
export async function loginUser(input: LoginInput): Promise<AuthResponse> {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    select: {
      ...SAFE_USER_SELECT,
      password: true,
    },
  });

  if (!user) {
    await bcrypt.compare(input.password, DUMMY_BCRYPT_HASH);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const isPasswordValid = await bcrypt.compare(input.password, user.password);
  if (!isPasswordValid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const safeUser: SafeUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };

  const token = signAuthToken({ sub: safeUser.id, role: safeUser.role });
  return { user: safeUser, token };
}

/** Fetch the currently authenticated user's safe profile by ID. */
export async function getCurrentUser(userId: string): Promise<SafeUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_SELECT,
  });

  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authenticated user not found');
  }

  return user;
}

/**
 * Acknowledge logout for stateless JWT authentication.
 * Client-side token removal is required because stateless JWTs are not revoked on the server.
 */
export function logoutUser(): { message: string } {
  return {
    message:
      'Logged out. Remove the JWT on the client; stateless tokens are not invalidated on the server.',
  };
}
