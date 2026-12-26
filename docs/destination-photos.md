# Destination photos

The Overview tab requests photos for the trip's destination. Shutterstock is used when the account has a configured API token and subscription. Wikimedia Commons images from the matching travel or encyclopedia article fill any remaining slots. Only supported reusable licenses are shown, with credits and license links.

## Render environment variables

| Variable | Value |
| --- | --- |
| `SHUTTERSTOCK_SUBSCRIPTION_ID` | `15f22be6bcc7492e91d25ec22554ca82` |
| `SHUTTERSTOCK_API_TOKEN` | Your Shutterstock API access token with image licensing permission |

The subscription ID identifies the plan. It cannot authenticate API requests. See the [Shutterstock licensing tutorial](https://www.shutterstock.com/developers/documentation/tutorial) and [API reference](https://api-reference.shutterstock.com/) for account access and licensing requirements. Set these values in the backend service's environment on Render. The frontend does not need them.

The backend stores licensed copies and reuses them for the same normalized destination. It reserves at most 500 license attempts per UTC calendar month across this database. Failed attempts count toward this local limit. Shutterstock's own subscription limit still applies, including usage outside this application. Without the token or subscription ID, the Commons fallback remains available.

Photo selection favors scenic views, good resolution and varied subjects. Commons thumbnails also receive a lightweight exposure, color and detail check. Selection is automatic, so results depend on the available licensed photographs. Existing Shutterstock licenses are reused when possible.

Run `node --test test/destinationPhotos.test.js` from the backend directory to check the photo selection and cache behavior.
