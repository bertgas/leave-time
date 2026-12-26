# Flight leave time

A web app that works back from a flight's departure and says when to leave. Each step moves in 5-minute increments.

- `site/` is the whole app: plain HTML, CSS and JavaScript, with no build step.
- `scripts/build_data.py` fetches FAA airport status and airport forecasts. Both are public and need no key.
- `.github/workflows/site.yml` runs that script about every 15 minutes and deploys to GitHub Pages.

## Set up

In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**. Then run **Actions > Update site**.

## Where trips are kept

Trips stay in the browser that entered them. They are never sent to GitHub. "Copy trip link" puts one trip in the link itself, after the `#`, so anyone with that link can read it, including the starting address.

## Limits

- No live traffic, flight status or security waits. Free sources for these need a key or don't allow it.
- GitHub can run scheduled jobs late. It also turns them off in a public repository after 60 days without activity; turn them back on in the Actions tab.
- Forecasts cover roughly the next 24 to 30 hours.

## Run it locally

```
python3 scripts/build_data.py
python3 -m http.server -d site 8000
```
