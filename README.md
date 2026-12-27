# AdMob from Mobile Chat

Run AdMob mediation from a chat with an AI assistant, with your computer switched off.

You ask for numbers or a change. The assistant shows you exactly what would change. You say yes. A small script in your own Google Sheet makes the change and reports back.

```
You  <->  AI assistant  <->  "Requests" tab in your private Google Sheet  <->  Apps Script timer  <->  AdMob
```

There is no server and no API key to store. The script runs in your Google account with your own access.

## What it can do

- **Read:** your mediation groups, their floors, and earnings by group, line and country.
- **Suggest:** floors for a group, worked out from your own country prices.
- **Copy** a group with its lines to the countries you choose.
- **Add floors** beside the live ones, each with its own AdMob waterfall ad unit.
- **Switch off** floors that it added. It knows them by their exact name and price, and leaves other lines alone. Floors in a copied group keep the old name, so switch those off in AdMob.

## What protects your account

- Only the one app that you write in the code can be changed.
- Each change is planned first, and applied only after a row is marked `APPROVED`. Each row runs once.
- If AdMob no longer gives the same plan, nothing is changed.
- The sheet must belong to you alone. If Google lists another editor, or the Requests tab is not locked, the script stops. Never share the sheet by link: anyone who can edit it can also edit the script, which runs with your access, and this script does not check for shared links.
- There is a limit on changes a day, on floors in one change, and on the price of a floor.
- Each change is written to a Log tab first, and read back from AdMob afterwards.

**Know the weak point.** The assistant writes `APPROVED` with your access, so Google cannot tell your yes from the assistant's. The limits in the code are what holds if the assistant makes a mistake. Keep them low.

**Also know this**

- Google's permission covers your whole AdMob account and all your sheets. The one-app limit is in the code, not in Google's permission.
- Your earnings, group names and ad unit IDs are saved in the sheet, so your AI provider sees them when the assistant reads it.
- There is no undo for a copied group: pause it in AdMob. Switched-off floors leave their waterfall ad units in AdMob.

## Status

Tests pass against a fake AdMob and Google's published API format. **This version has not been run on a real AdMob account yet.** Start with `REPORT`, then `CHECK`, then one small floor.

It uses beta and alpha parts of the AdMob API with limited access. Google may answer 403 until your account manager turns them on, and may change them.

## Start

1. [Set it up](docs/SETUP.md)
2. [Give your assistant its instructions](docs/ASSISTANT.md)

## Tests

`npm test` needs Node 18 or newer. It downloads Google's public API descriptions and touches no account.

This can change live ad settings and earnings. Use it at your own risk. It is not a Google product.
