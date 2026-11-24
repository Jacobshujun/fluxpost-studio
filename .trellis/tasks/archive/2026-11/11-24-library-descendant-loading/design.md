# Design

- Keep collection navigation state independent of the image query. Track explicit branch expansion/collapse in the page, with the active collection's ancestor path revealed by default. Search only reveals matching paths.
- Parse the gallery URL with the browser's stored preference as a default. Explicit checkbox changes write both the preference and the URL. List and batch selection use the same effective filter.
- Store Canvas scope as a flat `includeDescendants` boolean on the image node. Use one serialized query for the first and later pages. Tie visible results and cursors to that query and invalidate prior requests on a scope change.
- Both browsing surfaces send an explicit boolean for ordinary collections. Leave other callers and the server's default untouched. No schema/data migration.
