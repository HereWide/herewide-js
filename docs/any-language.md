# Actions for a site in any language

Python, PHP, Ruby, .NET, Java, Go: if your app has an OpenAPI 3 description, AI agents can use it without you writing any code. HereWide runs beside your app and calls it like any other client. You need Node.js 22.12 or later on that machine; your app does not change.

```bash
# your app is running, then:
npx herewide@next actions init --from http://localhost:8000/openapi.json   # an address, or a file
npx herewide@next actions serve
npx herewide@next actions try http://localhost:4100/api/actions
```

`init` writes two files: `herewide.actions.json`, which you review, and `herewide.openapi.json`, a copy of your description. Reads that anybody may already call are offered. Everything your description protects, and everything that changes something, is offered to nobody until you give it an `access`.

## Where your description is

| Framework | Description |
|---|---|
| FastAPI | `http://localhost:8000/openapi.json` (built in), or without starting it: `python -c "import json; from main import app; print(json.dumps(app.openapi()))" > openapi.json` |
| Django REST framework | drf-spectacular: `python manage.py spectacular --format openapi-json --file openapi.json` |
| Laravel | Scramble: `http://localhost:8000/docs/api.json` |
| ASP.NET Core | `MapOpenApi()`: `http://localhost:<port>/openapi/v1.json`, with the port your app prints |
| Spring | springdoc-openapi: `http://localhost:8080/v3/api-docs` |
| Anything else | Describe the routes agents may use in an OpenAPI 3 file, in JSON |

Tested on a running FastAPI app. The others are where each tool documents its description; they have not been run here.

## On your website

Run `npx herewide@next actions serve` beside your app and pass its path on, for example in nginx:

```nginx
location /api/actions { proxy_pass http://127.0.0.1:4100; proxy_set_header Host $host; }
```

| Variable | What it does |
|---|---|
| `SITE_HOSTS` | Your site's names (`shop.example,www.shop.example`). A request for any other name is refused. |
| `API_BASE_URL` | Where your app answers, when it is not where `init` found it. |
| `API_AUTHORIZATION` | The `Authorization` header your app expects from this server. It is only used for operations you mark `exposeProtected: true`. |
| `PORT`, `HOST` | Where it listens. By default port 4100, on this machine only. |
| `HEREWIDE_PROJECT_KEY`, `HEREWIDE_API_KEY` | See every call in HereWide, and approve and set rules there. Without them nothing is sent anywhere. |

A change is carried out once for each request id, also after a restart (kept in `.herewide/actions.db`).

## What it does not do

- **Purchases.** A price must be worked out by your server, so a purchase needs a few lines of code: [An API you already have](actions.md).
- **Actions for one signed-in customer.** They need your app's own sign-in, also in code.
- **Answers your description does not list.** If your API answers 201 where the description says only 200, the agent is told that the result is uncertain, and the log says why. Correct the description, then run `init` again.
