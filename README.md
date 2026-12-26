# Flight leave time

A web app that works back from a flight's departure and says when to leave. Each step moves in 5-minute increments.

- `site/` is the whole app: plain HTML, CSS and JavaScript, with no build step.
- `scripts/build_data.py` fetches FAA airport status and airport forecasts. Both are public and need no key.
- `lookup/` is an optional Cloudflare Worker that fills in flight details from a flight number.
- `.github/workflows/site.yml` runs that script about every 15 minutes and deploys to GitHub Pages.

## Set up

In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**. Then run **Actions > Update site**.

## Where trips are kept

Trips stay in the browser that entered them. They are never sent to GitHub. "Copy backup link" puts every trip and the lookup settings in one private link. "Copy trip link" puts one trip in the link itself, after the `#`, so anyone with that link can read it, including the starting address.

## Limits

- No live security waits. Flight details and drive times need the lookup service below.
- GitHub can run scheduled jobs late. It also turns them off in a public repository after 60 days without activity; turn them back on in the Actions tab.
- Forecasts cover roughly the next 24 to 30 hours.

## Flight lookup

The site is public, so it can't hold a flight-data key. `lookup/` keeps the key on Cloudflare and answers only requests with the right access code. It stops at 95 paid lookups in any 31 days and remembers recent answers. Data comes from [AeroDataBox](https://aerodatabox.com/), whose free plan is for non-commercial use and requires credit.

1. Subscribe to the free AeroDataBox plan on RapidAPI and copy the key.
2. [Deploy the lookup to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/bertgas/leave-time/tree/main/lookup). Enter the key as `RAPIDAPI_KEY` and make up an `ACCESS_CODE` of at least 12 characters.
3. In the app, tap **Fill in flight details** and enter the Worker's address and the access code. Both stay on that device. **Change lookup settings > Copy setup link** sets up another device in one step.

**Drive times (optional).** Create a free [TomTom key](https://my.tomtom.com/keys) and add it to the Worker as a secret named `TOMTOM_KEY`. TomTom's free plan [blocks requests past the allowance](https://docs.tomtom.com/platform/documentation/my-tomtom/freemium-and-pay-as-you-grow-faqs) instead of billing, and the Worker also stops at 2,000 TomTom calls in any 31 days. The starting address is sent to TomTom and remembered on Cloudflare for about a day. A phone position, sent only while **Current location** is on, is not stored. Airport positions come from [OurAirports](https://ourairports.com/data/) (public domain).

**Where is my plane.** `GET /?plane=` returns an aircraft's position from [adsb.lol](https://www.adsb.lol/) ([ODbL](https://opendatacommons.org/licenses/odbl/1-0/)), or [adsb.fi](https://adsb.fi/) (personal, non-commercial use) if that fails, plus its flights that day from AeroDataBox. Positions are free. The flight list counts toward the 95 paid lookups and is kept for an hour.

**Updating.** The deploy button makes Cloudflare its own copy of `lookup/`. To deploy straight from this repository instead, open the Worker's **Settings > Builds**, disconnect the copy, connect this repository, and set the root directory to `lookup`. Pushes then update the Worker.

Never commit a key, the access code or the Worker's address. Tests: `cd lookup && node --test`.

## Run it locally

```
python3 scripts/build_data.py
python3 -m http.server -d site 8000
```
