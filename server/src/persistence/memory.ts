/** In-memory user repository (dev without MONGODB_URI, tests). */
import type { StoredUser, UserRepository } from "./types.js";
import { EmailAlreadyExistsError } from "./types.js";

const usersByEmail = new Map<string, StoredUser>();
const usersById = new Map<string, StoredUser>();

export const memoryUsers: UserRepository = {
  async getUserByEmail(email) {
    return usersByEmail.get(email.trim().toLowerCase()) ?? null;
  },
  async getUserById(id) {
    return usersById.get(id) ?? null;
  },
  async createUser(email, passwordHash) {
    const normalized = email.trim().toLowerCase();
    if (usersByEmail.has(normalized)) throw new EmailAlreadyExistsError();
    const user: StoredUser = {
      id: `usr_${crypto.randomUUID()}`,
      email: normalized,
      passwordHash,
      createdAt: new Date().toISOString(),
    };
    usersByEmail.set(normalized, user);
    usersById.set(user.id, user);
    return user;
  },
};

export function clearMemoryUsersForTest(): void {
  usersByEmail.clear();
  usersById.clear();
}
