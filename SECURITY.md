# Security

Please don't open a public issue for a security problem. Report it privately through
[GitHub's security advisories](https://github.com/juliansunn/tideline/security/advisories/new),
with the steps to reproduce it and what someone could do with it.

This is a small project looked after in spare time, so there's no promised response
time or bounty. Fixes go to `main` and the hosted site; older versions aren't patched.

Useful to know when looking:

- There are no accounts and no user data on the server. Scores and settings stay in the
  browser.
- The API routes in `app/api/` proxy public data sources. Ways to make them fetch
  something they shouldn't, or to use up a source's request limit, are worth reporting.
- `ADSB_LOL_KEY` is the only secret, and it should never reach the browser.
