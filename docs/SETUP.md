# Setup

You need a Google account that can already manage the AdMob account, and an assistant that can read and write Google Sheets.

## 1. Sheet and script

1. Make a new Google Sheet with the account that will run it. Do not share it with anyone, also not by link. Anyone who can edit the sheet can change the script that runs with your access.
2. Open **Extensions > Apps Script**.
3. Copy in the three files from `src/`. For `appsscript.json`, first tick **Show "appsscript.json" manifest file in editor** in Project Settings.

## 2. Google Cloud project

1. Make a project in the [Google Cloud console](https://console.cloud.google.com/) and turn on the **AdMob API**.
2. Set up the OAuth consent screen. With Google Workspace, choose Internal. Otherwise choose External. While such an app is in Testing, Google ends its permission after 7 days and the timer stops, so publish the app to production for your own use. Google then shows a warning that it is not verified.
3. In Apps Script, open **Project Settings > Google Cloud Platform project** and enter the project number.

## 3. Settings, at the top of `Code.gs`

| | |
|---|---|
| `AM_PUBLISHER` | `pub-...` |
| `AM_APP` | The one app that may be changed, `ca-app-pub-...~...` |
| `AM_PREFIX` | Start of the names of floors made here |
| `AM_MAX_FLOOR` | Highest floor in USD |
| `AM_MAX_DAY`, `AM_MAX_PRICES` | Changes a day, and floors in one change |

## 4. Start

1. Run `amSetup` once in the editor and give permission. It makes the Requests tab, locks it to you and starts the timer.
2. Add a row with Request `1`, Status `RUN`, Job `REPORT`, Details `{"period":"7 days"}`.
3. Compare the numbers with AdMob's own site before you approve any change.

## Switch it off

Put `OFF` in cell M1 of the Requests tab, or delete the trigger in Apps Script under **Triggers**.

Keep your filled-in copy private. Never commit your IDs to a public repository.
