# Share images (link previews)

The live share image is `packages/web/src/og.png` (1200×630). The build copies it to `/og.png`.

- `option-b-logo.png`: live since Dec 9, 2026. Logo with "Less Hassle. More Golf."
- `option-a-cover.png`: alternative. Matches the cover page: "Plan the Trip. Skip The Group Chat".

To switch, copy the option you want over `packages/web/src/og.png`, update `og:image:alt` in `scripts/bundle-web.mjs`, and deploy.
Files in this folder are not served by the site.
