# Security

VestaPilot holds a key to a physical display in someone's home, so reports are
taken seriously and answered.

## Reporting a problem

Please do not open a public issue for a vulnerability. Use GitHub's private
reporting instead: on this repository, open **Security**, then **Report a
vulnerability**. Include what you found, how to reproduce it, and what an
attacker could do with it.

You should hear back within a week. This is a volunteer project, so a fix may
take longer than that, but you will be told what is happening.

## What counts

- Anything that lets someone other than the owner post to a board, change its
  limits, or read the Vestaboard key.
- A way for an assistant holding an access token to do more than post within
  the owner's limits.
- A way for a channel to reach something other than the public internet, or
  to read another channel's settings.
- Leaks of a token, a session or a secret setting into a page, a log, a tool
  result or an error message.

## What to know about the design

- Each deployment has one owner and lives in that owner's own Cloudflare
  account. There is no shared service and nobody else's data.
- The first visitor to a fresh deployment sets the owner password. Open your
  address right after deploying, or set the `SETUP_TOKEN` variable first.
- The Vestaboard key is stored in the deployment's Durable Object storage. It
  is never returned by any page or tool.
- Access tokens do not expire. Revoke them on the owner page.
- If you connect VestaPilot to Cloudflare for updates, it stores a Cloudflare
  token that can replace Workers in your account. Disconnect on the owner
  page and delete the token at Cloudflare to end that.

## Supported versions

The `main` branch. Update by syncing your fork.
