import { Router, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { query, queryOne } from "../db";
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  parseExpiry,
} from "../utils/token";
import { requireAuth } from "../middleware/auth";
import dotenv from "dotenv";

dotenv.config();

const router = Router();

interface UserRow {
  id: string;
  name: string;
  username: string;
  password_hash: string;
  password_salt: string;
  role: string;
  is_active: number;
}

// POST /auth/login
router.post("/login", async (req: Request, res: Response) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      res.status(400).json({ message: "Username and password are required" });
      return;
    }

    const user = await queryOne<UserRow>(
      "SELECT * FROM users WHERE username = $1 AND is_deleted = 0",
      [username]
    );

    if (!user) {
      res.status(401).json({ message: "Invalid credentials" });
      return;
    }

    if (!user.is_active) {
      res.status(403).json({ message: "Account is deactivated" });
      return;
    }

    const valid = bcrypt.compareSync(password, user.password_hash);
    if (!valid) {
      res.status(401).json({ message: "Invalid credentials" });
      return;
    }

    const tokenPayload = { userId: user.id, username: user.username, role: user.role };
    const accessToken = signAccessToken(tokenPayload);
    const refreshToken = signRefreshToken(tokenPayload);

    // Store refresh token
    const expiresMs = parseExpiry(process.env.REFRESH_TOKEN_EXPIRY || "7d");
    await query(
      "INSERT INTO refresh_tokens (user_id, token, expires_at, created_at) VALUES ($1, $2, NOW() + INTERVAL '7 days', NOW())",
      [user.id, refreshToken]
    );

    // Update last login
    await query(
      "UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1",
      [user.id]
    );

    res.json({
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        role: user.role,
      },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ message: "Login failed" });
  }
});

// POST /auth/refresh
router.post("/refresh", async (req: Request, res: Response) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      res.status(400).json({ message: "Refresh token required" });
      return;
    }

    // Verify the JWT
    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      res.status(401).json({ message: "Invalid refresh token" });
      return;
    }

    // Check it exists in DB and isn't revoked
    const stored = await queryOne(
      "SELECT id FROM refresh_tokens WHERE token = $1 AND user_id = $2",
      [refreshToken, payload.userId]
    );
    if (!stored) {
      res.status(401).json({ message: "Refresh token revoked" });
      return;
    }

    // Rotate: delete old, issue new
    await query("DELETE FROM refresh_tokens WHERE token = $1", [refreshToken]);

    const newAccessToken = signAccessToken({
      userId: payload.userId,
      username: payload.username,
      role: payload.role,
    });
    const newRefreshToken = signRefreshToken({
      userId: payload.userId,
      username: payload.username,
      role: payload.role,
    });

    await query(
      "INSERT INTO refresh_tokens (user_id, token, expires_at, created_at) VALUES ($1, $2, NOW() + INTERVAL '7 days', NOW())",
      [payload.userId, newRefreshToken]
    );

    res.json({ accessToken: newAccessToken, refreshToken: newRefreshToken });
  } catch (err) {
    console.error("Refresh error:", err);
    res.status(500).json({ message: "Token refresh failed" });
  }
});

// POST /auth/logout
router.post("/logout", requireAuth, async (req: Request, res: Response) => {
  try {
    const { refreshToken } = req.body;
    if (refreshToken) {
      await query("DELETE FROM refresh_tokens WHERE token = $1", [refreshToken]);
    }
    res.json({ message: "Logged out" });
  } catch (err) {
    res.status(500).json({ message: "Logout failed" });
  }
});

// POST /auth/change-password
router.post("/change-password", requireAuth, async (req: Request, res: Response) => {
  try {
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword) {
      res.status(400).json({ message: "Old and new passwords required" });
      return;
    }
    if (newPassword.length < 6) {
      res.status(400).json({ message: "Password must be at least 6 characters" });
      return;
    }

    const user = await queryOne<UserRow>(
      "SELECT * FROM users WHERE id = $1 AND is_deleted = 0",
      [req.user!.userId]
    );
    if (!user) {
      res.status(404).json({ message: "User not found" });
      return;
    }

    if (!bcrypt.compareSync(oldPassword, user.password_hash)) {
      res.status(401).json({ message: "Current password is incorrect" });
      return;
    }

    const newHash = bcrypt.hashSync(newPassword, 10);
    const salt = bcrypt.genSaltSync(10);
    await query(
      "UPDATE users SET password_hash = $1, password_salt = $2, updated_at = NOW(), sync_status = 'pending' WHERE id = $3",
      [newHash, salt, user.id]
    );

    // Revoke all refresh tokens for this user
    await query("DELETE FROM refresh_tokens WHERE user_id = $1", [user.id]);

    res.json({ message: "Password changed" });
  } catch (err) {
    console.error("Change password error:", err);
    res.status(500).json({ message: "Failed to change password" });
  }
});

// GET /auth/me - get current user
router.get("/me", requireAuth, async (req: Request, res: Response) => {
  try {
    const user = await queryOne(
      "SELECT id, name, username, email, phone, role, is_active, created_at FROM users WHERE id = $1 AND is_deleted = 0",
      [req.user!.userId]
    );
    if (!user) {
      res.status(404).json({ message: "User not found" });
      return;
    }
    res.json(user);
  } catch (err) {
    res.status(500).json({ message: "Failed to get user" });
  }
});

export default router;
