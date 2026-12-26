# Deploying VestaPilot, step by step

This guide is for people who have never used Cloudflare or GitHub. It takes
about fifteen minutes, costs nothing, and needs no programming and nothing
installed on your computer.

When you finish you will have your own private VestaPilot at its own web
address, running in your own Cloudflare account. Nobody else can see it or
use it, including the people who wrote it.

## Before you start

You need three things.

1. **Your Vestaboard's Read/Write API key.** In the Vestaboard app or web
   app, open your board's settings, find the API section and turn on the
   Read/Write API. Copy the key it shows and keep it somewhere safe for a
   few minutes.
2. **A Cloudflare account.** Free. Sign up at https://dash.cloudflare.com/sign-up
   with an email address. You do not need a domain name or a payment card.
3. **A GitHub account.** Free. Sign up at https://github.com/signup.
   Cloudflare keeps a copy of VestaPilot here for you, which is also how
   you get updates later.

## 1. Press the button

Open https://github.com/mattbaylisFL/vestapilot and press **Deploy to
Cloudflare**. Sign in to Cloudflare if it asks.

## 2. Connect GitHub

Cloudflare asks to connect to your GitHub account so it can put your copy
of VestaPilot there. Approve it. You can let it use all repositories or
only the new one; either works.

## 3. Fill in the setup page

Cloudflare shows a short form. Most of it is already filled in and can be
left alone.

- **Project name:** leave it as `vestapilot`, or choose your own. This
  becomes part of your address.
- **SETUP_TOKEN:** make up a phrase, for example four random words, and
  remember it. You will type it once in step 5. It stops anyone else
  claiming your VestaPilot in the minute before you get to it.
- **ALLOW_SIMULATED_BOARDS:** leave it as `false`.
- **UPDATE_CHECK:** leave it as `true`, so your owner page can tell you
  when a newer version is out.
- **Build and deploy commands:** leave them as they are.

Press **Create and deploy**.

## 4. Wait about a minute

Cloudflare copies the project, builds it and starts it. When it finishes it
shows your address: the project name, then a name Cloudflare gave your
account, then Cloudflare's own domain. Open it.

## 5. Claim it

The first page asks for the setup token from step 3 and a new password.
This password is only for your VestaPilot. Choose a good one and save it.

## 6. Connect your board

Paste the Read/Write key from "Before you start" and choose your timezone.
Your board shows a short welcome message when the key works.

The key is stored inside your own Cloudflare account. It is never shown
again on any page and is never given to an assistant.

## 7. Set your limits

On the same page, set your quiet hours and how many posts a day you want
to allow. Everything that posts to the board stays inside these.

## 8. Put it to work

- **Channels:** turn on Today, Weather, Countdown, Calendar or Quote of the
  day, fill in the settings and press "Run it now" to see one.
- **An assistant:** any AI assistant that can use a remote MCP server will
  work. Add your address followed by `/mcp` as a custom connector. In Claude,
  for example, open Settings, then Connectors, and choose "Add custom
  connector". In ChatGPT, turn on developer mode in the settings and add a
  custom connector there. Approve it in the browser window that opens. Then
  ask the assistant to read `https://your-address/skill.md`. The README has
  more detail under "Connect an assistant".

## Afterwards

- **Bookmark your address.** It is the only way in.
- **Updates.** Your owner page says when a newer version is out. There are
  two ways to install it, and both keep your settings.
  - **From the owner page.** Under **Updates**, follow the two steps to make
    a Cloudflare token and paste it in. After that, **Update now** installs a
    new version with one press, or check the box to have new versions
    installed by themselves within a day. Only releases signed by the
    project are installed. The token lets VestaPilot replace Workers in your
    Cloudflare account; it is stored in your own account and you can delete
    it at Cloudflare at any time.
  - **By hand.** Open your copy of VestaPilot on GitHub and press **Sync
    fork** (or "Update branch") when it offers to. Cloudflare redeploys by
    itself. If you update from the owner page, do not also push changes to
    your GitHub copy unless it is up to date: Cloudflare would put that
    older copy back.
- **Forgot the password?** In the Cloudflare dashboard open your Worker,
  then Settings, then Variables. Add a variable named `RESET_OWNER` with
  the value `true`, open `/setup` on your address, choose a new password,
  then delete the variable.
- **Stop using it.** Delete the Worker in the Cloudflare dashboard. That
  removes everything it stored, including the key.

## If something goes wrong

- **The build fails.** Press retry once. If it fails again, open an issue
  and paste the last lines of the build log. Never paste your key or your
  address.
- **"That is not the setup token."** It is the phrase from step 3, exactly
  as typed. You can see or change it in the Cloudflare dashboard under your
  Worker's Settings, Variables and Secrets.
- **The board shows nothing.** Check that the key is the Read/Write key,
  not one of the other kinds of key, and that quiet hours are not in
  force right now.
- **Stuck anywhere else.** Ask in the project's
  [Discussions](https://github.com/mattbaylisFL/vestapilot/discussions). Someone has probably hit the same thing.
- **Have an assistant do it.** If your AI assistant can run commands on
  your computer, ask it to read https://vestapilot.com/install.md and set
  VestaPilot up for you. You still type your password and your Vestaboard
  key yourself.
