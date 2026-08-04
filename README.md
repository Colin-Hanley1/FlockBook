# Flockbook

A small field-journal UI backed by Supabase.

## Connect Supabase

1. Create a Supabase project.
2. Open the SQL Editor and run [`supabase/schema.sql`](supabase/schema.sql).
3. Copy the project URL and publishable/anon key into [`supabase-config.js`](supabase-config.js).
4. In Supabase Auth, enable the Email provider and choose whether new accounts must confirm their email.
5. Serve the folder over HTTP, for example:

   ```bash
   python3 -m http.server 4173
   ```

The browser client uses Supabase Auth for email/password sign-in, the `sightings` table for entries, and the `field-photos` Storage bucket for images. Family names are stored in `family_name` when the iNaturalist lookup returns one. The SQL policies scope rows and uploads to the signed-in user. The collection groups all sightings by species, shows the total sighting count, alerts after a first sighting, and lets you add or replace a photo on an existing entry. Supabase’s browser client is initialized with `createClient`, existing users use `signInWithPassword`, and new users use `signUp`. See the [Supabase JavaScript initialization docs](https://supabase.com/docs/reference/javascript/initializing), [password sign-in docs](https://supabase.com/docs/reference/javascript/auth-signinwithpassword), and [sign-up docs](https://supabase.com/docs/reference/javascript/auth-signup).

The journal works offline. New sightings and selected photos are stored in browser `localStorage`, labeled `ON DEVICE`, and automatically uploaded when a signed-in Supabase session becomes available. The Refresh control retries the connection and sync. Local photo data is compressed before storage when the browser supports canvas.

Signed-in users can use `Share` to copy a read-only collection link. Public visitors do not need an account and can browse, filter, sort, and enlarge photos, but the shared view has no add, replace, or delete controls. Run the updated [`supabase/schema.sql`](supabase/schema.sql) once to create the share-token table and public read-only RPC.

Scientific-name lookup calls the iNaturalist taxa API. There is intentionally no embedded fallback catalog: if the web service is unavailable, the lookup reports that state and the scientific-name field can be left blank.
