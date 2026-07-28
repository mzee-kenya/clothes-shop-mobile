# Clothes Shop Manager — Backend Server

REST API server for multi-device sync. Receives data pushed from the mobile app and stores it in PostgreSQL.

## Quick Start

### 1. Install PostgreSQL

- **Windows**: Download from https://www.postgresql.org/download/windows/
- **Mac**: `brew install postgresql@16`
- **Linux**: `sudo apt install postgresql`

### 2. Setup

```bash
cd server

# Install dependencies
npm install

# Copy and edit environment config
copy .env.example .env
# Edit .env with your PostgreSQL password

# Create database + tables
npm run db:create

# Create default owner account
npm run db:seed

# Start development server
npm run dev
```

### 3. Connect the Mobile App

1. Open the app → Settings → Database & Server → Configure Server URL
2. Enter: `http://YOUR_COMPUTER_IP:3000` (find your IP with `ipconfig`)
3. Login with: `admin` / `admin123`

## API Endpoints

### Authentication

| Method | Path | Description |
|--------|------|-------------|
| POST | `/auth/login` | Login, returns JWT tokens |
| POST | `/auth/refresh` | Refresh access token |
| POST | `/auth/logout` | Revoke refresh token |
| POST | `/auth/change-password` | Change password |
| GET | `/auth/me` | Get current user |

### Sync (all require Bearer token)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/sync/:entity` | List entities (optional `?since=ISO_DATE`) |
| GET | `/sync/:entity/:id` | Get single entity |
| POST | `/sync/:entity` | Upsert entity by UUID |
| DELETE | `/sync/:entity/:id` | Soft-delete entity |

### Entity types: `users`, `products`, `sales`, `sale-items`, `customers`, `suppliers`, `expenses`, `stock-movements`

### Health

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Database connection check |

## Deploy to Production

### Option A: Railway (easiest)

1. Create account at https://railway.app
2. New Project → Deploy from repo
3. Add PostgreSQL database plugin
4. Set environment variables
5. Deploy

### Option B: DigitalOcean / VPS

```bash
# On your VPS
sudo apt update && sudo apt install postgresql nginx nodejs npm
git clone your-repo && cd server
npm install
# Setup .env, create database, start with pm2
npm install -g pm2
pm2 start dist/index.js --name clothesshop-api
pm2 save
```

### Option C: Docker

```bash
docker-compose up -d
```

## Architecture

```
Mobile App (SQLite)  ──HTTP POST──►  This Server  ──SQL──►  PostgreSQL
                                          │
Device 2 (SQLite)  ──HTTP POST───────┘
```

- Mobile app pushes local changes every 30 seconds
- Server upserts by UUID (idempotent — safe to retry)
- Multiple devices can sync simultaneously
- Server is the single source of truth once online
