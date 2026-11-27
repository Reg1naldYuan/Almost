# Almost

Almost is a real-time planner for group activities. Friends can share firm limits and flexible preferences privately, consider small adjustments, and agree on an option together.

[Try Almost](https://almost.app.space/)

## Try the group flow

1. Create an activity, then copy its invitation link.
2. Open the link in a private window or a second browser and join as another participant.
3. Review the same option in both windows. A firm limit rules it out. A flexible preference may prompt that participant to accept or decline an adjustment privately.
4. Once an option fits, agree in both windows. The confirmed option offers an iCalendar download.

Dates and times can be flexible independently. If everyone has reviewed the options and none fits, the group can add an alternative or look for another venue.

## Run locally

Use Node.js 22.15+ or a supported newer LTS release. From the repository root, run:

```sh
npx wrangler@4.168.0 dev --local --port 8789
```

Open [the local preview](http://127.0.0.1:8789/). The core room flow runs locally with no account or API key. Live integrations require DeepSpace's runtime bindings. The automated tests provide simulated integration responses:

```sh
node --test tests/planner.test.mjs
```

## Architecture

- [`public/`](public/) contains the browser UI and serves the bundled city suggestions from [GeoNames data](https://www.geonames.org/export/).
- [`worker.js`](worker.js) handles room requests in a Cloudflare Worker deployed through DeepSpace. Each room uses a Durable Object for persistent state and WebSocket notifications. An HttpOnly session cookie lets the server return each participant's own private responses.
- [`planner-model.js`](planner-model.js) ranks compatible options and requires explicit agreement from every participant.
- [`integrations.js`](integrations.js) routes provider requests through the DeepSpace integration proxy.

## DeepSpace integrations

| Integration | How Almost uses it |
| --- | --- |
| OpenAI | Turns a short activity description into an editable draft. |
| OpenWeatherMap | Shows a forecast for an outdoor activity within the five-day forecast window. |
| Email | Verifies opt-in email addresses and sends private reminders when the group needs another option. |
| SerpAPI | Looks up alternative venues. The live test hit the provider's search quota, so the app also offers a Google Maps search link. |
