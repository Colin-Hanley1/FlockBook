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

The browser client uses Supabase Auth for email/password sign-in, the `sightings` table for entries, and the private `field-photos` Storage bucket for originals. Family names are stored in `family_name` when the iNaturalist lookup returns one. The SQL policies scope rows and uploads to the signed-in user. The collection groups all sightings by species, shows the total sighting count, alerts after a first sighting, and lets you add or replace a photo on an existing entry. Supabase’s browser client is initialized with `createClient`, existing users use `signInWithPassword`, and new users use `signUp`. See the [Supabase JavaScript initialization docs](https://supabase.com/docs/reference/javascript/initializing), [password sign-in docs](https://supabase.com/docs/reference/javascript/auth-signinwithpassword), and [sign-up docs](https://supabase.com/docs/reference/javascript/auth-signup).

The journal works offline. New sightings and selected photos are stored in account-scoped browser `localStorage`, labeled `ON DEVICE`, and automatically uploaded when a signed-in Supabase session becomes available. Anonymous device entries are not assigned to an account automatically; after sign-in, use `Sync on-device entries` to explicitly move them into that account. The Refresh control retries the connection and sync. Local photo data is compressed before storage when the browser supports canvas.

Signed-in users can use `Share` to copy a read-only collection link. Public visitors do not need an account and can browse, filter, sort, and enlarge photos, but the shared view has no add, replace, or delete controls. Shared photos are copied to the public `field-share-photos` bucket only while sharing is enabled; `Revoke share` removes the token and those copies. Run the updated [`supabase/schema.sql`](supabase/schema.sql) once to create the share-token table, idempotent sync columns, private photo policies, share-photo bucket, and public read-only RPC.

Sightings can be edited after saving. The collection can be filtered by family, year, location, or first sighting, and the current journal can be exported as JSON or CSV. JSON imports are added to the account-scoped offline queue and sync when a signed-in connection is available; photos are not included in exports.

Scientific-name lookup calls the iNaturalist taxa API. There is intentionally no embedded fallback catalog: if the web service is unavailable, the lookup reports that state and the scientific-name field can be left blank.
