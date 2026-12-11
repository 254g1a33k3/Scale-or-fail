<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/bcfd2cc0-12c7-4f30-87b9-bf87d1f24fbe

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Deploy on Vercel

1. Run [the Supabase migration](supabase/migrations/20261210_create_quiz_rooms.sql) in the Supabase SQL Editor.
2. In the Vercel project, set:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
3. Deploy:
   `npx vercel`

The local `.env.local` file is used for local server-side configuration and is excluded by `.gitignore`.

## Deploy on Render

1. Run the same Supabase migration in the Supabase SQL Editor.
2. In Render, set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as environment variables. Do not commit the service-role key.
3. Use `npm run build` as the build command and `npm start` as the start command.
4. Set the Render health check path to `/api/health`.
5. Keep this Web Service at one instance. Room mutations are serialized and persisted through the shared Supabase row, but live in-memory state and WebSocket connections are not coordinated across multiple Render instances.

The Render server restores rooms from Supabase at startup and requires these variables in production. Without them, it fails to start instead of silently running with volatile room state.

## Host room access and Auto Scale

Create each room with a host password (at least 8 characters). The room code and password can
then be used from another device to reopen the same host dashboard. Passwords are stored as
salted scrypt hashes. Existing rooms can have a password set or changed from the host dashboard
while the current host session is authenticated.

After an incorrect answer, a participant can use Auto Scale once per quiz. Their original answer
is retained, the failed question is marked as a passed Auto Scale cell in the survival matrix,
and the host activity feed records the event. Restarting the quiz resets the one-use allowance.

Before production rollout, run a controlled 300-participant load test against a staging deployment
and its configured Supabase project. Local in-memory tests validate application behavior but do not
certify Render/Supabase throughput or service limits. The Render server coalesces writes within its
single process; the Vercel API still reads and rewrites whole-room JSON independently, so avoid
serving the same live room from both deployments.
