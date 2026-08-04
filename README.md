# Flockbook

A small field-journal UI backed by Supabase.

## Connect Supabase

1. Create a Supabase project.
2. Open the SQL Editor and run [`supabase/schema.sql`](supabase/schema.sql).
3. Copy the project URL and publishable/anon key into [`supabase-config.js`](supabase-config.js).
4. In Supabase Auth, keep email magic links enabled and add your local/deployed URL to the redirect URL list.
5. Serve the folder over HTTP, for example:

   ```bash
   python3 -m http.server 4173
   ```

The browser client uses Supabase Auth for magic-link sign-in, the `sightings` table for entries, and the `field-photos` Storage bucket for images. The SQL policies scope rows and uploads to the signed-in user. Supabase’s browser client is initialized with `createClient`, and magic links use `signInWithOtp`. See the [Supabase JavaScript initialization docs](https://supabase.com/docs/reference/javascript/initializing) and [magic-link docs](https://supabase.com/docs/reference/javascript/auth-signinwithotp).

Scientific-name lookup calls the iNaturalist taxa API. There is intentionally no embedded fallback catalog: if the web service is unavailable, the lookup reports that state and the scientific-name field can be left blank.
