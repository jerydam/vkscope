# Setup

## On your own machine

```bash
pnpm install && pnpm local
```

This needs no accounts. Everything it writes is in `.local/`.

## Putting it online

Nothing is deployed yet. These steps need your accounts. Prices are from each company's website on 27 December 2026, without tax.

| What                 | Service                                              |            Monthly cost |
| -------------------- | ---------------------------------------------------- | ----------------------: |
| Database and sign-in | Supabase Free, or Pro if 500 MB is too small         |               $0 or $25 |
| Website              | Vercel Hobby, or any Node host                       |                      $0 |
| Indexer              | Koyeb eSmall, 1 GB                                   |                   $5.36 |
| Daily census         | Your own machine, or Koyeb medium (2 GB, 20 GB disk) |      $0 or up to $21.43 |
| Circuit builds       | A Linux server with 8 GB of memory                   | depends on the provider |
| Email                | Resend Free, 100 a day                               |                      $0 |
| Domain               | Any registrar                                        |                about $1 |

The smallest useful setup costs about **$6 a month**, without circuit builds. Without a build worker, submitted circuits wait in the queue.

### 1. Supabase

1. Create a project.
2. Run the migrations in `supabase/migrations/` with the Supabase CLI: `supabase link`, then `supabase db push`. Do **not** run `supabase/local/`.
3. In the SQL editor, give our role a password. Make one with `openssl rand -hex 24`, and keep it out of files that Git tracks.

   ```sql
   alter role vkscope_app login password 'paste-it-here';
   ```

4. In **Settings → API**, never add `vkscope` or `vkscope_private` to the exposed schemas.
5. In **Database settings**, download the certificate. It becomes `DATABASE_CA`. Copy the **transaction pooler** address and change its user from `postgres.<project>` to `vkscope_app.<project>`, with the password from step 3. It becomes `DATABASE_URL`.
6. In **Authentication → URL configuration**, set the site URL.
7. In **Authentication → Email templates**, set the link of both "Magic link" and "Confirm signup" to:

   ```text
   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}
   ```

8. In **Authentication → SMTP**, use Resend. Supabase's own sender allows only a few emails an hour.

#### Sharing a database with another application

vkscope keeps to its own schemas, `vkscope` and `vkscope_private`, and its role cannot reach other tables. To share a database, run only `20261226000000_init.sql`, in the SQL editor so that the other application's migration history stays as it is. Leave out the accounts migration, steps 6 to 8, `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. The site then runs without sign-in, watch lists and alerts.

We installed this first part on Supabase on 27 December 2026. The accounts migration is only tested on a local database.

### 2. Resend

Add your domain and its DNS records. Create a key that can only send. Set `RESEND_API_KEY` and `EMAIL_FROM`, such as `vkscope <alerts@example.org>`.

### 3. Website

On Vercel, choose this repository with `apps/web` as the root folder. [`vercel.json`](../apps/web/vercel.json) holds the build command and the region, Dublin. Change the region to the one nearest your database. Set the website values from [`.env.example`](../.env.example).

The rate limits trust the last address in `x-forwarded-for`. That is right for Vercel and for one proxy in front of the site. Check it if you add another.

### 4. Indexer

Build `docker/Dockerfile.indexer` with the repository root as context. Run one copy, with port 8000 for the health check. Set the indexer values from `.env.example`.

Load the first data, and run the census once a day:

```bash
node apps/indexer/dist/main.js import data/census-mainnet.json.gz
```

```bash
node apps/indexer/dist/main.js census mainnet
```

The mainnet census needs about 1 GB of memory and 5 GB of disk. Testnet needs more memory. We only ran it on a machine with 15 GB.

### 5. Build worker

Build `docker/Dockerfile.verifier`, and let the platform restart it each time it ends. It needs only `DATABASE_URL` and `DATABASE_CA`.

The sandbox needs **unprivileged user namespaces**. Many container platforms block them, and Koyeb does not say if it allows them. The worker tests this first and stops if it fails, so it never builds unprotected. A small Linux server with Docker works if the container may create user namespaces:

```bash
docker run --rm --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined --env-file verifier.env vkscope-verifier
```

These options loosen Docker's own protection so that the stricter inner sandbox can start. Use a server that holds nothing else.

We had no Docker on the build machine, so **the two images have not been built yet**. The same worker was tested without a container.

### 6. Before you announce it

- Turn on **private vulnerability reporting** in the GitHub repository, because `SECURITY.md` points to it.
- Set `REPOSITORY_URL`, and replace `COMMIT` in `packages/action/README.md`.
- Send yourself one alert, and check that it arrives.
