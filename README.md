# Sarkari Result Mirror

Automated daily mirror of https://sarkariresult.com.cm/ — deployed to Vercel.

## How it works
- GitHub Actions cron runs every day at 08:00 UTC (1:30 PM India time).
- Uses `website-downloader` with `--update` to fetch only new/changed pages.
- Pushes changes to this repo, which triggers a Vercel auto-deploy.

## Files
- `.github/workflows/daily-sync.yml` — the daily cron job.
- `vercel.json` — tells Vercel to serve `sarkariresult_backup/`.
- `sarkariresult_backup/` — the mirrored website.
