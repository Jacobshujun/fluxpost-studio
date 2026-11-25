# LingSuan async custom base URLs

## Goal

Honor the configured image route base URL when the user explicitly selects
`lingsuan_async`. The user requested removal of the fixed LingSuan domain
restriction after an Edge channel request delivered a real image.

## Acceptance

- Primary and backup routes can use compatible HTTPS origins and custom path
  prefixes for async submission and task queries.
- Reference ordering, opt-in OSS reference transport and GET-only task recovery
  remain covered by deterministic checks.
- Recover the existing completed Edge task through the normal application image
  generator without submitting another generation request.
- Run the complete offline baseline and record implementation and activation
  state separately.
