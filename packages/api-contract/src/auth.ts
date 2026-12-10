import { z } from "zod";

/** Sign in to a Whiff service (POST /api/auth/login). Server mode only. */
export const LoginBody = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});
export type LoginBody = z.infer<typeof LoginBody>;

/** Who is signed in (GET /api/auth/me, and the answer to a login). */
export interface MeResponse {
  user: { id: string; username: string; isAdmin: boolean };
}
