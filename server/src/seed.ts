import bcrypt from "bcryptjs";
import { pool, queryOne } from "./db";
import dotenv from "dotenv";

dotenv.config();

async function seed() {
  const username = process.env.SEED_USERNAME || "admin";
  const password = process.env.SEED_PASSWORD || "admin123";
  const name = process.env.SEED_NAME || "Shop Owner";

  // Check if owner exists
  const existing = await queryOne(
    "SELECT id FROM users WHERE username = $1",
    [username]
  );

  if (existing) {
    console.log(`User "${username}" already exists — skipping seed`);
    return;
  }

  const id = crypto.randomUUID();
  const salt = bcrypt.genSaltSync(10);
  const hash = bcrypt.hashSync(password, salt);
  const now = new Date().toISOString();

  await pool.query(
    `INSERT INTO users (id, name, username, password_hash, password_salt, role, is_active, created_at, updated_at, sync_status, is_deleted)
     VALUES ($1, $2, $3, $4, $5, 'owner', 1, $6, $7, 'synced', 0)`,
    [id, name, username, hash, salt, now, now]
  );

  console.log(`Owner account created:`);
  console.log(`  Username: ${username}`);
  console.log(`  Password: ${password}`);
  console.log(`  Role: owner`);
}

seed()
  .then(() => {
    console.log("Seed complete");
    process.exit(0);
  })
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
