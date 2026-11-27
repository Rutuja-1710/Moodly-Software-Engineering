# Moodly Backend

Backend API for the Moodly SRS v1.0 (Node.js + Express + PostgreSQL + Socket.IO).

## How to run

### 1. Install the tools
- Node.js 18 or newer (`node -v` to check)
- PostgreSQL 13 or newer. Easiest way is Docker; otherwise install PostgreSQL normally.

### 2. Install the project
```bash
cd moodly-backend
npm install
cp .env.example .env        # Windows: copy .env.example .env
```
Open `.env` and change `JWT_SECRET` to any long random text.

### 3. Start the database
**Option A: Docker (recommended)**
```bash
docker compose up -d
```
This creates a database `moodly` (user `moodly`, password `moodly`), which matches `.env.example`.

**Option B: PostgreSQL already installed**
```bash
psql -U postgres -c "CREATE USER moodly WITH PASSWORD 'moodly';"
psql -U postgres -c "CREATE DATABASE moodly OWNER moodly;"
```
(or change `DATABASE_URL` in `.env` to match your own setup)

### 4. Create the tables
```bash
npm run db:init
```
You should see: `Database ready: tables created and moods seeded.`

### 5. Start the server
```bash
npm run dev      # restarts on file changes
# or
npm start
```
Open http://localhost:4000/health. You should see `{"ok":true}`.

## Quick test (curl)

```bash
# Register (returns access_token)
curl -X POST localhost:4000/api/v1/auth/register -H "Content-Type: application/json" \
  -d '{"name":"Asha","username":"asha","email":"asha@example.com","password":"password123","birth_year":2002}'

# Use the token on protected routes
TOKEN=paste_access_token_here

# Upload a pin (image or MP4)
curl -X POST localhost:4000/api/v1/pins -H "Authorization: Bearer $TOKEN" \
  -F media=@photo.jpg -F title="Rainy cafe corner" -F tags="cafe,rain,coffee"

# Pick a mood, then get the mood-ranked feed
curl -X PUT localhost:4000/api/v1/moods/current -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"mood":"cozy"}'
curl localhost:4000/api/v1/feed -H "Authorization: Bearer $TOKEN"

# Create a Time Capsule board
curl -X POST localhost:4000/api/v1/boards -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Me in 2027","is_time_capsule":true,"unlock_at":"2027-01-01T00:00:00Z","capsule_note":"Hello future me"}'
```
You can also import these into Postman or Thunder Client (VS Code).

Phone OTP and password reset print their code/token in the terminal during development.

Making a moderator/admin: register normally, then in `psql`:
```sql
UPDATE users SET role = 'admin' WHERE username = 'asha';
```

## Co-Pin Rooms (real time)
1. Owner creates a board, invites friends (`POST /api/v1/boards/:id/collaborators`), then `POST /api/v1/rooms {board_id}`.
2. Each client connects with Socket.IO and sends its access token:
```js
const socket = io('http://localhost:4000', { auth: { token } });
socket.emit('room:join', { room_id: 1 }, (res) => console.log(res));   // returns current shortlist
socket.emit('pin:add',   { pin_id: 5 });
socket.emit('reaction',  { pin_id: 5, emoji: '😍' });   // send again to remove
socket.emit('vote',      { pin_id: 5 });                // send again to remove
socket.on('room:update', (state) => console.log(state.shortlist));  // ranked by votes
```
Maximum 20 people per room.

## API overview (all under `/api/v1`)

| Area | Endpoints |
|---|---|
| Auth (FR-1) | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/otp/request`, `/auth/otp/verify` |
| Profile (FR-2, FR-3) | `GET/PATCH/DELETE /users/me`, `GET /users/me/export`, `GET /users/:username`, `POST /users/me/become-creator`, `GET /users/me/dashboard` (FR-19) |
| Pins (FR-4, FR-6) | `POST /pins` (multipart `media`), `GET/PATCH/DELETE /pins/:id`, `GET /pins/:id/related`, `GET /pins/:id/share` |
| Social (FR-9, FR-10) | `POST/DELETE /pins/:id/like`, `GET/POST /pins/:id/comments`, `POST/DELETE /users/:id/follow`, `POST/DELETE /boards/:id/follow`, `GET /notifications`, `POST /notifications/read` |
| Boards (FR-5, FR-12) | `POST /boards`, `GET /boards`, `GET/PATCH/DELETE /boards/:id`, `POST/DELETE /boards/:id/pins`, `PUT /boards/:id/pins/order`, `POST/DELETE /boards/:id/collaborators`, `GET /boards/by-user/:username` |
| Feed (FR-7, FR-11, FR-15) | `GET /feed?mood=&cursor=`, `POST /feed/usage`, `GET /moods`, `PUT /moods/current` |
| Search (FR-8, FR-14) | `GET /search?q=&type=&mood=&color=%23aabbcc&page=`, `GET /search/suggest?q=` |
| Rooms (FR-13) | `POST /rooms`, `GET /rooms/:id`, `POST /rooms/:id/close` + Socket.IO events |
| Safety (FR-16 to FR-18) | `POST /reports`, `GET/POST/DELETE /blocks/:userId`, `POST /copyright-claims`, `GET /mod/queue`, `POST /mod/pins/:id/approve`, `/remove`, `DELETE /mod/comments/:id`, `POST /mod/users/:id/warn`, `/suspend`, `/reinstate`, `POST /admin/moods`, `POST /admin/users/:id/role` |

## Folder structure
```
db/schema.sql        all tables (PostgreSQL) + the 6 moods
src/app.js           Express setup, security middleware, route mounting
src/server.js        starts HTTP + Socket.IO + scheduled jobs
src/routes/          one file per area (auth, pins, boards, feed, ...)
src/services/        mood tagging, colour palette, notifications, moderation, board permissions
src/realtime.js      Co-Pin Rooms (Socket.IO)
src/jobs/scheduler.js  Time Capsule unlock + cleanup jobs
```

## What is simplified (and where to upgrade)
| SRS item | In this code | For production |
|---|---|---|
| Google / Apple login | Not included (needs your client IDs). Email and phone OTP work. | Verify provider ID token in `routes/auth.js`, then call `issueTokens()` |
| SMS / email sending | OTP and reset tokens are printed to the terminal | Plug in an SMS / email provider |
| ML mood tagging (FR-11) | Keyword tagger in `services/mood.js`; creators can override with `mood_tags` | Replace `autoTagMoods()` with a model |
| Harmful-content scan (FR-16) | Blocked-word check in `services/moderation.js`; flagged pins are held for review | Call an image-moderation service |
| Search | PostgreSQL `ILIKE` | Elasticsearch / OpenSearch |
| Storage | Local `uploads/` folder, images resized to WebP (thumb 320px, medium 1080px) | S3-compatible storage + CDN |
| Video | Stored as uploaded; 60-second limit not checked | Check with `ffprobe`, transcode in a worker |
| Queue / cache | Work runs inside the request; no Redis | Redis cache, RabbitMQ/SQS workers, Redis adapter for Socket.IO |
| Push notifications | Saved in the database only | FCM / APNs in `services/notify.js` |
