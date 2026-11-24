# Design

Historical downloads use the original cache filename position. An edited item records the cache URL by exact source URL while still exposing ordered downloads to existing consumers. Never infer the edited position from an existing file name. Consumers that combine remote and cached images use the explicit associations when present. The editor submits its existing ordered source URL list.

For the incident record, use the confirmed nine live OSS URLs as the manual image list so the current local runtime can immediately serve it. Preserve unmodified raw collection data and save the previous row locally. Verify the current selection under the database row lock before replacing those references.
