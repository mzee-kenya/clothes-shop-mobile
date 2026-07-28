import { Pool } from "pg";
import { readFileSync } from "fs";
import { join } from "path";
import dotenv from "dotenv";

dotenv.config();

async function createDatabase() {
  // Connect to default postgres database to create our DB
  const adminPool = new Pool({
    host: process.env.DB_HOST || "localhost",
    port: parseInt(process.env.DB_PORT || "5432"),
    database: "postgres",
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "",
  });

  const dbName = process.env.DB_NAME || "clothes_shop";

  try {
    // Check if database exists
    const result = await adminPool.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [dbName]
    );

    if (result.rows.length === 0) {
      await adminPool.query(`CREATE DATABASE "${dbName}"`);
      console.log(`Database "${dbName}" created`);
    } else {
      console.log(`Database "${dbName}" already exists`);
    }
  } catch (err) {
    console.error("Failed to create database:", err);
    throw err;
  } finally {
    await adminPool.end();
  }

  // Connect to our database and run schema
  const appPool = new Pool({
    host: process.env.DB_HOST || "localhost",
    port: parseInt(process.env.DB_PORT || "5432"),
    database: dbName,
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "",
  });

  try {
    const schema = readFileSync(join(__dirname, "schema.sql"), "utf-8");
    await appPool.query(schema);
    console.log("Schema applied successfully");
  } catch (err) {
    console.error("Failed to apply schema:", err);
    throw err;
  } finally {
    await appPool.end();
  }
}

createDatabase()
  .then(() => {
    console.log("Database setup complete");
    process.exit(0);
  })
  .catch((err) => {
    console.error("Setup failed:", err);
    process.exit(1);
  });
