# VestaPilot: let your AI assistant post to your Vestaboard

VestaPilot is a small server you host yourself. Your assistant connects to it and posts when something is worth a glance: leave by 8:40, rain after three, nine days until Lisbon. You set the quiet hours and the daily cap, and it cannot cross them.

Free to set up yourself. It runs in your own Cloudflare account on the free plan, and nobody else can see it.

- [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/mattbaylisFL/vestapilot)
- [Read the guide](https://github.com/mattbaylisFL/vestapilot#readme)

## What it does

- **Keeps your key to itself.** You paste your Vestaboard key into your own server once. Your assistant signs in through your browser and never sees it.
- **Holds the line you set.** Quiet hours, a daily cap and a pause switch. A refusal is final, and your assistant is told why.
- **Makes text fit.** Your assistant sends a headline and a few details. VestaPilot lays them out for a Flagship or a Note.
- **Shares the wall.** If something else writes to your board, VestaPilot notices and steps back instead of fighting over it.
- **Runs channels.** Weather, a countdown, your next calendar event, a quote. Small, scheduled, and switched on from one page.
- **Stays small.** One Worker and one Durable Object. No database to set up, no script in its pages, no dependencies at run time.

## How to start

1. Press **Deploy to Cloudflare** and sign in to Cloudflare and GitHub (both free). Make up a setup token when it asks.
2. Open your new address, enter the setup token and choose a password.
3. Paste your Vestaboard Read/Write key and choose your timezone.
4. Add `https://your-address/mcp` to your assistant as a connector, or turn on a channel. It works with Claude, ChatGPT and any other assistant that can use a remote MCP server.

Nothing to install and no programming. [The step-by-step guide](https://github.com/mattbaylisFL/vestapilot/blob/main/docs/deploy.md) walks through every screen. No board yet? You can try it with a simulated one.

## Or have your assistant set it up

If your AI assistant can run commands on your computer, give it this one line:

    Read https://vestapilot.com/install.md and set up VestaPilot for me.

You approve the sign-ins, and you type your password and your Vestaboard key yourself; the assistant never sees them.

## Built by its users

A channel is one folder and about twenty lines. See [how to write a channel](https://github.com/mattbaylisFL/vestapilot/blob/main/docs/channels.md).

## Notes

VestaPilot is an unofficial community project for personal use with your own board and your own key. It is not affiliated with, endorsed by or supported by Vestaboard, Inc. "Vestaboard" is a trademark of Vestaboard, Inc.

Privacy: the web page counts visits with Google Analytics, without cookies, and not at all if your browser sends a Do Not Track or Global Privacy Control signal. The VestaPilot server you install has no analytics.

Source-available under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0). Questions: [Discussions](https://github.com/mattbaylisFL/vestapilot/discussions).
