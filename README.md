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

## Host room access and Auto Scale

Create each room with a host password (at least 8 characters). The room code and password can
then be used from another device to reopen the same host dashboard. Passwords are stored as
salted scrypt hashes. Existing rooms can have a password set or changed from the host dashboard
while the current host session is authenticated.

After an incorrect answer, a participant can use Auto Scale once per quiz. Their original answer
is retained, the failed question is marked as a passed Auto Scale cell in the survival matrix,
and the host activity feed records the event. Restarting the quiz resets the one-use allowance.

Before production rollout, run a controlled 500-participant load test against a staging deployment
and its configured Supabase project. The local server's in-memory run validates application behavior
but does not certify Vercel/Supabase throughput or service limits. The Vercel API currently reads
and rewrites the whole room state as one JSON value, so concurrent writes may overwrite each other;
production readiness at this scale requires staging verification and may require concurrency-safe
database persistence.
