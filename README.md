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
