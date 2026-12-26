# Calendar

The next thing on your calendar today, each morning at 07:20. Posts nothing on a day with nothing left on it.

## Settings

- **Calendar address (.ics)**: the secret iCal address from your calendar app (in Google Calendar: Settings, your calendar, "Secret address in iCal format"). Anyone holding it can read the calendar, so it is stored as a secret and never shown again.
- **Include all-day events**: whether an all-day event counts when nothing timed is left.

## Data

Your own calendar feed, fetched once per run. Understands single events and the common repeating ones (daily, weekly on chosen weekdays, monthly on the same day number, yearly). It does not understand "second Tuesday" style rules or individually moved instances; see `ics.ts`.
